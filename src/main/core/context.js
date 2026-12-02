'use strict';

const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;

const MODEL_CONTEXT_RULES = [

  { pattern: /claude-3(?:-7|-5|\.5)?/i, limit: 200000 },
  { pattern: /claude/i, limit: 100000 },

  { pattern: /deepseek-(?:flash|v4)/i, limit: 1000000 },

  { pattern: /deepseek-(?:v3|r1)/i, limit: 128000 },
  { pattern: /deepseek-(?:chat|coder|reasoner)/i, limit: 128000 },
  { pattern: /deepseek/i, limit: 128000 },

  { pattern: /glm-(?:5|4-long)/i, limit: 1000000 },

  { pattern: /glm-4\.7/i, limit: 200000 },

  { pattern: /glm-4(?:[.-]|\b)|glm-4\.5/i, limit: 128000 },
  { pattern: /glm-3/i, limit: 32768 },

  { pattern: /minimax-text/i, limit: 1000000 },
  { pattern: /abab6\.5/i, limit: 245760 },
  { pattern: /abab/i, limit: 32768 },

  { pattern: /moonshot-v1-128k|kimi-latest|kimi/i, limit: 128000 },
  { pattern: /moonshot-v1-32k/i, limit: 32768 },
  { pattern: /moonshot-v1-8k/i, limit: 8192 },

  { pattern: /o1|o3-mini/i, limit: 200000 },
  { pattern: /gpt-4o|gpt-4-turbo/i, limit: 128000 },
  { pattern: /gpt-4-32k/i, limit: 32768 },
  { pattern: /gpt-4\b/i, limit: 8192 },
  { pattern: /gpt-3\.5-turbo-16k/i, limit: 16385 },
  { pattern: /gpt-3\.5/i, limit: 16385 },

  { pattern: /qwen2\.5-(?:72b|32b|14b)/i, limit: 131072 },
  { pattern: /qwen2\.5-coder/i, limit: 131072 },
  { pattern: /qwen2\.5-7b/i, limit: 131072 },
  { pattern: /qwen2\.5/i, limit: 32768 },
  { pattern: /qwen-max|qwen-plus|qwen-turbo/i, limit: 131072 },
  { pattern: /qwen2/i, limit: 32768 },
  { pattern: /qwen/i, limit: 32768 },

  { pattern: /hunyuan-(?:turbos|large)/i, limit: 131072 },
  { pattern: /hunyuan-mt/i, limit: 32768 },
  { pattern: /hunyuan/i, limit: 32768 },

  { pattern: /llama-3\.[123]/i, limit: 131072 },
  { pattern: /llama-3\b/i, limit: 8192 },
  { pattern: /llama-2/i, limit: 4096 },

  { pattern: /mistral-large|codestral/i, limit: 128000 },
  { pattern: /mistral|mixtral/i, limit: 32768 }
];

const DEFAULT_CONTEXT_WINDOW = 32768;

const DEFAULT_THRESHOLD_RATIO = 0.8;

const learnedLimits = new Map();

function recordLearnedContextLimit(modelName, limit) {
  const name = String(modelName || '').trim();
  const num = Number(limit);
  if (name && Number.isFinite(num) && num >= 1024 && num <= 10000000) {
    learnedLimits.set(name.toLowerCase(), Math.round(num));
  }
}

function getLearnedContextLimit(modelName) {
  const name = String(modelName || '').trim().toLowerCase();
  return learnedLimits.get(name) || 0;
}

function extractContextLimitFromModelObj(modelObj) {
  if (!modelObj || typeof modelObj !== 'object') return 0;

  const candidates = [
    modelObj.context_length,
    modelObj.max_model_len,
    modelObj.context_window,
    modelObj.input_token_limit,
    modelObj.inputTokenLimit,
    modelObj.max_context_length,
    modelObj.top_provider?.context_length,
    modelObj.limits?.context,
    modelObj.per_request_limits?.context_length
  ];

  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 1024 && num <= 10000000) {
      return Math.round(num);
    }
  }

  return 0;
}

const ERROR_CONTEXT_PATTERNS = [
  /maximum context (?:length|window) is (\d+)/i,
  /context (?:length|window) is (\d+)/i,
  /context (?:limit|window|length) of (\d+)/i,
  /exceeds? the (?:maximum|limit of|context length of) (\d+)/i,
  /tokens? > (\d+) maximum/i,
  /exceeded (?:model )?limit of (\d+)/i,
  /maximum is (\d+)/i,
  /context_length_exceeded.*?(\d{4,8})/i,
  /最大上下文.*?(\d{4,8})/i,
  /上下文.*?超过.*?(\d{4,8})/i
];

function extractContextLimitFromError(err) {
  const text = typeof err === 'string' ? err : err?.message || err?.error?.message || String(err || '');
  if (!text) return 0;

  for (const pattern of ERROR_CONTEXT_PATTERNS) {
    const m = text.match(pattern);
    if (m && m[1]) {
      const num = Number(m[1]);
      if (Number.isFinite(num) && num >= 1024 && num <= 10000000) {
        return Math.round(num);
      }
    }
  }

  return 0;
}

function getModelContextLimit(modelName, customLimit = 0) {
  const custom = Number(customLimit);
  if (Number.isFinite(custom) && custom > 0) return Math.round(custom);

  const name = String(modelName || '').trim();
  if (!name) return DEFAULT_CONTEXT_WINDOW;

  const learned = learnedLimits.get(name.toLowerCase());
  if (learned && learned > 0) return learned;

  for (const rule of MODEL_CONTEXT_RULES) {
    if (rule.pattern.test(name)) {
      return rule.limit;
    }
  }

  return DEFAULT_CONTEXT_WINDOW;
}

function estimateTokens(text) {
  const str = String(text || '');
  let count = 0;
  for (const ch of str) {
    count += CJK_RE.test(ch) ? 1 : 0.28;
  }
  return Math.ceil(count);
}

function estimateMessagesTokens(messages) {
  if (!Array.isArray(messages)) return 0;
  let total = 0;
  for (const msg of messages) {
    if (!msg) continue;
    total += 4;
    total += estimateTokens(msg.role);
    total += estimateTokens(msg.content);
  }
  total += 3;
  return total;
}

function checkContextBudget({
  model,
  customLimit,
  input,
  maxOutputTokens = 0,
  thresholdRatio = DEFAULT_THRESHOLD_RATIO
}) {
  const contextLimit = getModelContextLimit(model, customLimit);
  const thresholdTokens = Math.floor(contextLimit * thresholdRatio);

  const inputTokens = Array.isArray(input)
    ? estimateMessagesTokens(input)
    : estimateTokens(input);

  const totalEstimatedTokens = inputTokens + Math.max(0, Math.ceil(maxOutputTokens || 0));
  const usageRatio = Number((totalEstimatedTokens / contextLimit).toFixed(4));
  const exceedsThreshold = totalEstimatedTokens >= thresholdTokens;
  const headroomTokens = Math.max(0, contextLimit - totalEstimatedTokens);

  return {
    contextLimit,
    thresholdTokens,
    totalEstimatedTokens,
    usageRatio,
    exceedsThreshold,
    headroomTokens
  };
}

module.exports = {
  MODEL_CONTEXT_RULES,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_THRESHOLD_RATIO,
  recordLearnedContextLimit,
  getLearnedContextLimit,
  extractContextLimitFromModelObj,
  extractContextLimitFromError,
  getModelContextLimit,
  estimateTokens,
  estimateMessagesTokens,
  checkContextBudget
};
