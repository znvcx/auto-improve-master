import { StringDecoder } from 'node:string_decoder';

export const USAGE_MARKER = '__AIM_USAGE__ ';

/**
 * Normalize a Claude `result` event (`modelUsage` or `usage`) into an array of per-model usage records.
 */
export function extractClaudeTokenEntries(resultEvent, fallbackModel = 'sonnet') {
  if (!resultEvent || typeof resultEvent !== 'object') return [];
  const entries = [];
  const modelUsage = resultEvent.modelUsage;

  if (modelUsage && typeof modelUsage === 'object' && Object.keys(modelUsage).length > 0) {
    for (const [modelName, stats] of Object.entries(modelUsage)) {
      if (!stats || typeof stats !== 'object') continue;
      const inputTokens = Number(stats.inputTokens) || 0;
      const outputTokens = Number(stats.outputTokens) || 0;
      const thinkingTokens = Number(stats.thinkingTokens) || 0;
      const cacheReadTokens = Number(stats.cacheReadInputTokens) || 0;
      const cacheCreationTokens = Number(stats.cacheCreationInputTokens) || 0;
      entries.push({
        provider: 'claude',
        model: modelName,
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        cacheCreationTokens,
        totalTokens: inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheCreationTokens,
        costUsd: Number(stats.costUSD) || 0,
      });
    }
    if (entries.length > 0) return entries;
  }

  const u = resultEvent.usage;
  if (u && typeof u === 'object') {
    const inputTokens = Number(u.input_tokens) || 0;
    const outputTokens = Number(u.output_tokens) || 0;
    const thinkingTokens = Number(u.output_tokens_details?.thinking_tokens) || 0;
    const cacheReadTokens = Number(u.cache_read_input_tokens) || 0;
    const cacheCreationTokens = Number(u.cache_creation_input_tokens) || 0;
    entries.push({
      provider: 'claude',
      model: fallbackModel,
      inputTokens,
      outputTokens,
      thinkingTokens,
      cacheReadTokens,
      cacheCreationTokens,
      totalTokens: inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheCreationTokens,
      costUsd: Number(resultEvent.total_cost_usd) || 0,
    });
  }
  return entries;
}

/**
 * Normalize an Antigravity (`agy`) `result` event into an array of per-model usage records.
 */
export function extractAgyTokenEntries(resultEvent, modelName = 'gemini-4-hydrogen-medium') {
  const payload = resultEvent?.result || resultEvent;
  const u = payload?.usage;
  if (!u || typeof u !== 'object') return [];

  const inputTokens = Number(u.input_tokens) || 0;
  const outputTokens = Number(u.output_tokens) || 0;
  const thinkingTokens = Number(u.thinking_tokens) || 0;
  const cacheReadTokens = Number(u.cache_read_tokens) || 0;
  const totalTokens = Number(u.total_tokens) || (inputTokens + outputTokens + thinkingTokens + cacheReadTokens);

  if (totalTokens === 0 && inputTokens === 0 && outputTokens === 0) return [];

  return [{
    provider: 'agy',
    model: modelName,
    inputTokens,
    outputTokens,
    thinkingTokens,
    cacheReadTokens,
    cacheCreationTokens: 0,
    totalTokens,
    costUsd: 0,
  }];
}

/**
 * Normalize a Codex (`codex exec --json`) `turn.completed` event.
 * OpenAI counts cached tokens inside input and reasoning tokens inside output.
 */
export function extractCodexTokenEntries(event, modelName = 'gpt-6.2-sol:medium') {
  const u = event?.usage;
  if (!u || typeof u !== 'object') return [];

  const input = Number(u.input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  const cacheReadTokens = Number(u.cached_input_tokens) || 0;
  const thinkingTokens = Number(u.reasoning_output_tokens) || 0;
  if (input + output === 0) return [];

  return [{
    provider: 'codex',
    model: modelName,
    inputTokens: Math.max(0, input - cacheReadTokens),
    outputTokens: Math.max(0, output - thinkingTokens),
    thinkingTokens,
    cacheReadTokens,
    cacheCreationTokens: 0,
    totalTokens: input + output,
    costUsd: 0,
  }];
}

/**
 * Merge normalized token usage entries into an accumulator map keyed by `provider:model`.
 */
export function mergeTokenUsage(targetMap, entries) {
  const map = targetMap && typeof targetMap === 'object' ? targetMap : {};
  for (const entry of entries || []) {
    if (!entry || !entry.model) continue;
    const provider = entry.provider || 'claude';
    const key = `${provider}:${entry.model}`;
    const prev = map[key] || {
      provider,
      model: entry.model,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      runs: 0,
    };
    prev.inputTokens += Number(entry.inputTokens) || 0;
    prev.outputTokens += Number(entry.outputTokens) || 0;
    prev.thinkingTokens += Number(entry.thinkingTokens) || 0;
    prev.cacheReadTokens += Number(entry.cacheReadTokens) || 0;
    prev.cacheCreationTokens += Number(entry.cacheCreationTokens) || 0;
    prev.totalTokens += Number(entry.totalTokens) || 0;
    prev.costUsd += Number(entry.costUsd) || 0;
    prev.runs += 1;
    map[key] = prev;
  }
  return map;
}

/**
 * Parse a `__AIM_USAGE__ <json>` line into normalized token usage entries.
 */
export function parseUsageMarkerLine(line) {
  const idx = line.indexOf(USAGE_MARKER);
  if (idx === -1) return null;
  const jsonPart = line.slice(idx + USAGE_MARKER.length).trim();
  try {
    const parsed = JSON.parse(jsonPart);
    return Array.isArray(parsed.entries) ? parsed.entries : null;
  } catch {
    return null;
  }
}

/**
 * Create a streaming NDJSON parser for `claude`, `agy` or `codex` JSON stdout chunks.
 */
export function createStreamJsonPrinter({ provider, model, onText, onUsageEntries }) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let evt;
    try {
      evt = JSON.parse(trimmed);
    } catch {
      onText(`${line}\n`);
      return;
    }

    if (!evt || typeof evt !== 'object' || Array.isArray(evt)) return;

    if (provider === 'codex') {
      const item = evt.item;
      if (evt.type === 'item.completed' && item?.type === 'agent_message') onText(`${item.text}\n`);
      else if (evt.type === 'item.started' && item?.type === 'command_execution') onText(`[outil] ${item.command}\n`);
      else if (evt.type === 'turn.failed') onText(`\nErreur : ${evt.error?.message || 'échec Codex'}\n`);
      else if (evt.type === 'error') onText(`\nAvertissement Codex : ${evt.message}\n`);
      else if (evt.type === 'turn.completed') {
        const entries = extractCodexTokenEntries(evt, model);
        if (entries.length > 0 && onUsageEntries) onUsageEntries(entries);
      }
      return;
    }

    if (provider === 'agy') {
      if (evt.event === 'step_update' && evt.step_update) {
        const su = evt.step_update;
        if (typeof su.text_delta === 'string' && su.text_delta.length > 0) {
          onText(su.text_delta);
        } else if (su.step_type === 'tool_call' && su.state === 'ACTIVE' && su.tool_name) {
          onText(`\n[outil] ${su.tool_name}\n`);
        }
      } else if (evt.event === 'result') {
        if (evt.result?.error) onText(`\nErreur : ${evt.result.error}\n`);
        const entries = extractAgyTokenEntries(evt, model);
        if (entries.length > 0 && onUsageEntries) onUsageEntries(entries);
      }
      return;
    }

    // Claude stream-json (--verbose)
    if (evt.type === 'assistant' && Array.isArray(evt.message?.content)) {
      for (const block of evt.message.content) {
        if (block.type === 'text' && block.text) {
          onText(`${block.text}\n`);
        } else if (block.type === 'tool_use' && block.name) {
          onText(`[outil] ${block.name}\n`);
        }
      }
    } else if (evt.type === 'result') {
      if (evt.is_error && evt.result) onText(`\nErreur : ${evt.result}\n`);
      const entries = extractClaudeTokenEntries(evt, model);
      if (entries.length > 0 && onUsageEntries) onUsageEntries(entries);
    }
  }

  return {
    push(chunk) {
      buffer += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk ?? '');
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
      }
    },
    flush() {
      buffer += decoder.end();
      if (buffer.trim()) handleLine(buffer);
      buffer = '';
    },
  };
}
