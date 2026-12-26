// An OpenAI-compatible chat completion client. The endpoint is operator configuration, not caller input, so it is
// checked with the service policy (http/https; private hosts only when the config allows them).
import { assertServiceHttpUrl } from "../net/urlGuard.js";

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason || new Error("aborted")); return; }
  const cleanup = () => signal?.removeEventListener("abort", onAbort);
  const t = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); cleanup(); reject(signal.reason || new Error("aborted")); };
  signal?.addEventListener("abort", onAbort, { once: true });
});

const endpoint = (baseUrl) => {
  const u = String(baseUrl || "").replace(/\/+$/, "");
  if (/\/(chat\/completions|responses)$/.test(u)) return u;
  if (/\/v\d+$/.test(u)) return `${u}/chat/completions`;
  return `${u}/v1/chat/completions`;
};

export class LLMError extends Error {
  constructor(message, {
    status = null, retryable = false, body = "", usage = null, content = "", toolCallingUnsupported = false,
  } = {}) {
    super(message);
    this.name = "LLMError";
    this.status = status;
    this.retryable = retryable;
    this.body = body;
    this.usage = usage;
    this.content = content;
    this.toolCallingUnsupported = Boolean(toolCallingUnsupported);
  }
}

export class LLMClient {
  constructor(config, { logger = console, allowPrivate = true } = {}) {
    this.config = config;
    this.logger = logger;
    this.url = endpoint(config.baseUrl);
    // The gateway is shared by every job. A small admission window keeps a burst of /script/generate calls from
    // overwhelming it (one request per job would otherwise all leave at once); waiters are FIFO and abort-aware.
    this.concurrency = Math.max(1, Number(config.concurrency ?? 2));
    this._active = 0;
    this._waiters = [];
    try {
      assertServiceHttpUrl(this.url, { allowPrivate, what: "llm.baseUrl" });
    } catch (e) {
      throw new Error(`llm.baseUrl: ${e.message}`, { cause: e });
    }
  }

  get available() { return !!(this.config.enabled && this.config.model); }
  get activeRequests() { return this._active; }
  get waitingRequests() { return this._waiters.length; }
  get stageNames() {
    return this.config.stageModels && typeof this.config.stageModels === "object"
      ? Object.keys(this.config.stageModels)
      : [];
  }

  stageOverride(stage) {
    const map = this.config.stageModels;
    if (!map || typeof map !== "object") return null;
    const key = String(stage || "").trim();
    if (key) {
      if (Object.hasOwn(map, key) && map[key] && typeof map[key] === "object") return map[key];
      const base = key.replace(/^agent-/, "").replace(/-(?:retry|repair)$/, "");
      if (base && base !== key && Object.hasOwn(map, base) && map[base] && typeof map[base] === "object") {
        return map[base];
      }
    }
    return Object.hasOwn(map, "*") && map["*"] && typeof map["*"] === "object" ? map["*"] : null;
  }

  chainFor(stage) {
    const override = this.stageOverride(stage);
    const entries = [
      override?.model || this.config.model,
      ...(Array.isArray(override?.fallbackModels) ? override.fallbackModels : []),
      ...(Array.isArray(this.config.fallbackModels) ? this.config.fallbackModels : []),
    ];
    const seen = new Set();
    const chain = [];
    for (const entry of entries) {
      const name = String(entry || "").trim();
      if (name && !seen.has(name)) { seen.add(name); chain.push(name); }
    }
    return chain;
  }

  _extraBodyFor(model, stage) {
    const rawMap = this.config.modelExtraBody;
    const byModel = rawMap && typeof rawMap === "object" && Object.hasOwn(rawMap, model) ? rawMap[model] : null;
    const byStage = this.stageOverride(stage)?.extraBody;
    return {
      ...(byModel && typeof byModel === "object" ? byModel : {}),
      ...(byStage && typeof byStage === "object" ? byStage : {}),
    };
  }

  _acquire(signal) {
    if (signal?.aborted) return Promise.reject(signal.reason || new Error("aborted"));
    if (this._active < this.concurrency) { this._active++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, onAbort: null };
      if (signal) {
        waiter.onAbort = () => {
          const at = this._waiters.indexOf(waiter);
          if (at >= 0) this._waiters.splice(at, 1);
          reject(signal.reason || new Error("aborted"));
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this._waiters.push(waiter);
    });
  }

  _release() {
    const next = this._waiters.shift();
    if (next) {
      next.signal?.removeEventListener?.("abort", next.onAbort);
      next.resolve();  // the slot is handed over; _active stays the same
    } else {
      this._active = Math.max(0, this._active - 1);
    }
  }

  // messages: [{role, content}]; opts: {temperature, maxTokens, json, timeoutMs, signal, label, stage, reasoningEffort}
  async chat(messages, opts = {}) {
    if (!this.available) throw new LLMError("LLM is not configured (llm.enabled / llm.model)");
    await this._acquire(opts.signal);
    try {
      return await this._chat(messages, opts);
    } finally {
      this._release();
    }
  }

  async _chat(messages, opts) {
    const stage = opts.stage ?? opts.label;
    const chain = this.chainFor(stage);
    let last = null;
    for (let i = 0; i < chain.length; i++) {
      const model = chain[i];
      try {
        return await this._chatWithModel(model, stage, messages, opts);
      } catch (e) {
        last = e;
        if (opts.signal?.aborted) throw opts.signal.reason || e;
        if (e instanceof LLMError && (e.status === 401 || e.status === 403 || e.toolCallingUnsupported)) throw e;
        // Let llm.json() strip response_format on the primary model before falling back to another model.
        if (opts.json && e instanceof LLMError && (e.status === 400 || e.status === 422)) throw e;
        if (i >= chain.length - 1) throw e;
        this.logger.warn?.(
          `LLM ${stage ? `(${stage}) ` : ""}model ${model} failed (${e.message}); falling back to ${chain[i + 1]}`,
        );
      }
    }
    throw last;
  }

  async _chatWithModel(model, stage, messages, opts) {
    const retries = Math.max(0, Number(opts.retries ?? this.config.retries ?? 2));
    const stageOverride = this.stageOverride(stage);
    const maxTokens = Math.max(256, Number(opts.maxTokens ?? stageOverride?.maxTokens ?? this.config.maxTokens ?? 8192));
    let last = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (opts.signal?.aborted) throw opts.signal.reason || new Error("aborted");
      if (attempt) {
        const baseDelay = Math.min(8000, 700 * 2 ** (attempt - 1));
        // +/-20% jitter prevents parallel AI jobs from retrying in lockstep against the shared gateway.
        await sleep(Math.round(baseDelay * (0.8 + Math.random() * 0.4)), opts.signal);
      }
      try {
        // A truncated answer (finish_reason=length) is retried with a bigger budget; the cap is only a guard
        // against an operator setting an absurd value, not a provider limit.
        return await this._once(model, stage, messages, attempt
          ? { ...opts, maxTokens: Math.min(131072, Math.round(maxTokens * (1 + attempt * 0.5))) }
          : { ...opts, maxTokens });
      } catch (e) {
        last = e;
        if (opts.signal?.aborted) throw opts.signal.reason || e;
        if (!(e instanceof LLMError) || !e.retryable || attempt === retries) throw e;
        this.logger.warn?.(`LLM ${stage ? `(${stage}) ` : ""}[${model}] attempt ${attempt + 1} failed: ${e.message}; retrying`);
      }
    }
    throw last;
  }

  async _once(model, stage, messages, opts) {
    const timeout = Math.max(1000, Number(opts.timeoutMs ?? this.config.timeoutMs ?? 120000));
    const controller = new AbortController();
    const onAbort = () => controller.abort(opts.signal.reason || new Error("aborted"));
    if (opts.signal) {
      if (opts.signal.aborted) throw opts.signal.reason || new Error("aborted");
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new LLMError(`LLM request timed out after ${Math.round(timeout / 1000)} s`,
                                                              { retryable: true })), timeout);
    const hasTools = Array.isArray(opts.tools) && opts.tools.length > 0;
    const serializedMessages = (Array.isArray(messages) ? messages : []).map((m) => {
      if (!m || typeof m !== "object") return m;
      const out = { role: m.role, content: m.content === undefined ? null : m.content };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) out.tool_calls = m.tool_calls;
      if (m.tool_call_id != null) out.tool_call_id = String(m.tool_call_id);
      if (m.name != null) out.name = String(m.name);
      return out;
    });
    const stageOverride = this.stageOverride(stage);
    const extraBody = this._extraBodyFor(model, stage);
    const body = {
      ...extraBody,
      model,
      messages: serializedMessages,
      temperature: Number(opts.temperature ?? stageOverride?.temperature ?? this.config.temperature ?? 0.85),
      max_tokens: Math.max(256, Number(opts.maxTokens ?? stageOverride?.maxTokens ?? this.config.maxTokens ?? 8192)),
      stream: false,
    };
    if (opts.json) body.response_format = { type: "json_object" };
    if (hasTools) {
      body.tools = opts.tools;
      if (opts.toolChoice !== undefined) body.tool_choice = opts.toolChoice;
    }
    // OpenAI-compatible thinking control; new-api maps it to the provider's own reasoning budget.
    // Precedence: explicit call opt > stage reasoningEffort > extraBody.reasoning_effort > global reasoningEffort.
    // An explicit empty extraBody.reasoning_effort omits the field instead of sending "" to the gateway.
    const callEffort = String(opts.reasoningEffort ?? "").trim();
    const stageEffort = String(stageOverride?.reasoningEffort ?? "").trim();
    const globalEffort = String(this.config.reasoningEffort ?? "").trim();
    const hasExtraEffort = Object.hasOwn(extraBody, "reasoning_effort");
    const extraEffort = hasExtraEffort ? String(extraBody.reasoning_effort ?? "").trim() : "";
    if (callEffort) body.reasoning_effort = callEffort;
    else if (stageEffort) body.reasoning_effort = stageEffort;
    else if (hasExtraEffort) {
      if (extraEffort) body.reasoning_effort = extraEffort;
      else delete body.reasoning_effort;
    } else if (globalEffort) body.reasoning_effort = globalEffort;
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (this.config.apiKey) headers.authorization = `Bearer ${this.config.apiKey}`;
    let response, text;
    try {
      response = await fetch(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
      text = await response.text();
    } catch (e) {
      if (controller.signal.aborted) throw controller.signal.reason || e;
      throw new LLMError(`LLM connection failed: ${e.message}`, { retryable: true });
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener?.("abort", onAbort);
    }
    if (!response.ok) {
      // Some gateways reject response_format; one retry without it is done by the caller's json fallback.
      const toolUnsupported = hasTools &&
        [400, 404, 422, 501].includes(response.status) &&
        /tool|function_call|tool_choice|not support|unsupported|unrecognized|unknown field|invalid.*tool/i.test(text);
      const retryable = !toolUnsupported &&
        (response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500);
      const hint = response.status === 401 || response.status === 403 ? " (check llm.apiKeyEnv)" : "";
      throw new LLMError(`LLM HTTP ${response.status}${hint}: ${text.slice(0, 300)}`, {
        status: response.status,
        retryable,
        body: text.slice(0, 2000),
        toolCallingUnsupported: toolUnsupported,
      });
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new LLMError(`LLM returned non-JSON: ${text.slice(0, 200)}`, { retryable: true }); }
    const choice = data?.choices?.[0];
    const finishReason = choice?.finish_reason || null;
    if (finishReason === "length")
      throw new LLMError("LLM answer was truncated (finish_reason=length); retrying with a larger maxTokens", {
        retryable: true, usage: data.usage || null,
        content: String(choice?.message?.content || "").slice(0, 20_000),
      });
    const rawToolCalls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : [];
    const toolCalls = rawToolCalls
      .filter((tc) => tc && typeof tc === "object" && tc.function && typeof tc.function.name === "string")
      .map((tc, idx) => ({
        id: String(tc.id || `call_${idx + 1}`),
        type: "function",
        function: {
          name: tc.function.name,
          arguments: typeof tc.function.arguments === "string"
            ? tc.function.arguments
            : JSON.stringify(tc.function.arguments ?? {}),
        },
      }));
    const rawContent = choice?.message?.content;
    const content = typeof rawContent === "string" ? rawContent.trim() : "";
    if (!content && !toolCalls.length)
      throw new LLMError("LLM returned an empty answer", { retryable: true });
    return {
      content,
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(finishReason ? { finishReason } : {}),
      usage: data.usage || null,
      model: data.model || model,
    };
  }

  // JSON answer: tries json mode, then a plain call (some gateways reject response_format).
  async json(messages, opts = {}) {
    try {
      return await this.chat(messages, { ...opts, json: true });
    } catch (e) {
      if (
        e instanceof LLMError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 401 &&
        e.status !== 403 &&
        e.status !== 404 &&
        e.status !== 429
      ) {
        return this.chat(messages, { ...opts, json: false });
      }
      throw e;
    }
  }
}
