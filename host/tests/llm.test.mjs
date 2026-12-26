import assert from "node:assert/strict";
import { test } from "node:test";
import { LLMClient } from "../ai/llm.js";
import { extractJson } from "../ai/json.js";
import { quietLogger } from "./helpers.mjs";

test("extractJson handles fences, prose and trailing commas", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('here you go: {"a":[1,2,],} done'), { a: [1, 2] });
  assert.equal(extractJson("no json"), null);
  assert.deepEqual(extractJson('{"a":"}"}'), { a: "}" }, "a brace inside a string does not end the object");
  // some gateways return the JSON object as a JSON string
  assert.deepEqual(extractJson(JSON.stringify(JSON.stringify({ a: 1 }))), { a: 1 });
  assert.deepEqual(extractJson('"{\\"a\\":\\"b\\"}"'), { a: "b" });
});

test("the LLM client posts to /chat/completions with the bearer key and retries 429", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body), auth: opts.headers.authorization });
    if (calls.length === 1) return new Response("busy", { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }], model: "test" }), { status: 200 });
  };
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "test-key",
      temperature: 0.2, maxTokens: 512, timeoutMs: 5000, retries: 1,
    }, { logger: quietLogger() });
    const r = await client.chat([{ role: "user", content: "hi" }]);
    assert.equal(r.content, "hello");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://api.example.com/v1/chat/completions");
    assert.equal(calls[0].auth, "Bearer test-key");
    assert.equal(calls[0].body.model, "test");
    assert.equal(calls[0].body.temperature, 0.2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the LLM client refuses a private endpoint when private services are disabled", () => {
  assert.throws(() => new LLMClient({
    enabled: true, baseUrl: "http://127.0.0.1:11434/v1", model: "x", apiKey: "", retries: 0,
  }, { logger: quietLogger(), allowPrivate: false }), /private/);
  assert.ok(new LLMClient({
    enabled: true, baseUrl: "http://127.0.0.1:11434/v1", model: "x", apiKey: "", retries: 0,
  }, { logger: quietLogger(), allowPrivate: true }));
});

test("the thinking effort is sent as reasoning_effort and omitted when unset", async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], model: "gemini-3.8-flash" }),
                        { status: 200 });
  };
  try {
    const base = { enabled: true, baseUrl: "https://api.example.com/v1", model: "gemini-3.8-flash", apiKey: "k",
                   retries: 0 };
    await new LLMClient({ ...base, reasoningEffort: "medium" }, { logger: quietLogger() })
      .chat([{ role: "user", content: "hi" }]);
    await new LLMClient({ ...base, reasoningEffort: "" }, { logger: quietLogger() })
      .chat([{ role: "user", content: "hi" }]);
    assert.equal(bodies[0].model, "gemini-3.8-flash");
    assert.equal(bodies[0].reasoning_effort, "medium");
    assert.equal("reasoning_effort" in bodies[1], false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a truncated answer is retried with a larger budget", async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "partial" }, finish_reason: "length" }] }),
                          { status: 200 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "complete" }, finish_reason: "stop" }] }),
                        { status: 200 });
  };
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "k",
      maxTokens: 1000, timeoutMs: 5000, retries: 1,
    }, { logger: quietLogger() });
    const result = await client.chat([{ role: "user", content: "write" }]);
    assert.equal(result.content, "complete");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].max_tokens, 1000);
    assert.equal(bodies[1].max_tokens, 1500);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLM requests wait in a FIFO window instead of all leaving at once", async () => {
  const gates = [];
  let active = 0;
  let peak = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => gates.push(resolve));
    active--;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
                        { status: 200 });
  };
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "k",
      concurrency: 2, maxTokens: 512, timeoutMs: 5000, retries: 0,
    }, { logger: quietLogger() });
    const running = [1, 2, 3].map(() => client.chat([{ role: "user", content: "hi" }]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(client.activeRequests, 2);
    assert.equal(client.waitingRequests, 1);
    gates.shift()();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(client.activeRequests, 2, "the waiting request takes the released slot");
    while (gates.length) gates.shift()();
    await Promise.all(running);
    assert.equal(peak, 2);
    assert.equal(client.activeRequests, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLMClient timeout covers stalled response.text() body reads", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => ({
    ok: true,
    status: 200,
    text: () => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => reject(opts.signal.reason || new Error("aborted")), { once: true });
    }),
  });
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "k",
      timeoutMs: 1000, retries: 0,
    }, { logger: quietLogger() });
    await assert.rejects(() => client.chat([{ role: "user", content: "hi" }]), /timed out/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLMClient supports stageModels, modelExtraBody, and fallbackModels matching MSST precedence", async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (body.model === "gemini-4-helium" && body.response_format) {
      return new Response("response_format unsupported", { status: 400 });
    }
    if (body.model === "gemini-4-helium") {
      return new Response("quota exceeded", { status: 503 });
    }
    if (body.model === "bad-auth") {
      return new Response("unauthorized", { status: 401 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
    }), { status: 200 });
  };
  try {
    const client = new LLMClient({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "gemini-4-helium",
      fallbackModels: ["deepseek-v4.1-flash"],
      reasoningEffort: "high",
      modelExtraBody: {
        "gemini-4-helium": { reasoning_effort: "high" },
        "deepseek-v4.1-flash": { reasoning_effort: "max" },
      },
      stageModels: {
        "tts-translate": {
          model: "kimi-k3.2-flash",
          extraBody: { reasoning_effort: "low" },
          maxTokens: 16384,
        },
        "dialogue": { maxTokens: 32768 },
      },
      apiKey: "k",
      retries: 0,
      maxTokens: 8192,
      temperature: 0.85,
    }, { logger: quietLogger() });

    // 1. Stage override routes tts-translate to kimi-k3.2-flash with low reasoning effort and 16384 max_tokens.
    const tr = await client.json([{ role: "user", content: "translate" }], { label: "tts-translate" });
    assert.equal(tr.model, "kimi-k3.2-flash");
    assert.equal(bodies[0].model, "kimi-k3.2-flash");
    assert.equal(bodies[0].reasoning_effort, "low");
    assert.equal(bodies[0].max_tokens, 16384);

    // 2. -retry suffix inherits base stage override.
    await client.chat([{ role: "user", content: "retry" }], { label: "dialogue-retry" });
    assert.equal(bodies[1].model, "gemini-4-helium");
    assert.equal(bodies[1].max_tokens, 32768);
    assert.equal(bodies[1].reasoning_effort, "high");

    // 3. json() strips response_format on primary first (no premature fallback), then falls back to deepseek with reasoning_effort=max.
    bodies.length = 0;
    const fb = await client.json([{ role: "user", content: "cast" }], { label: "cast" });
    assert.equal(fb.model, "deepseek-v4.1-flash");
    assert.equal(bodies.length, 3);
    assert.equal(bodies[0].model, "gemini-4-helium");
    assert.deepEqual(bodies[0].response_format, { type: "json_object" });
    assert.equal(bodies[1].model, "gemini-4-helium");
    assert.equal("response_format" in bodies[1], false);
    assert.equal(bodies[2].model, "deepseek-v4.1-flash");
    assert.equal(bodies[2].reasoning_effort, "max");

    // 4. Auth failure (401) never switches to fallbackModels.
    const authClient = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "bad-auth",
      fallbackModels: ["deepseek-v4.1-flash"], apiKey: "bad", retries: 0,
    }, { logger: quietLogger() });
    await assert.rejects(() => authClient.chat([{ role: "user", content: "hi" }]), (e) => e.status === 401);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLMClient stageOverride strips agent-/-repair, omits empty extraBody reasoning_effort, and json() skips 403/404 retries", async () => {
  const bodies = [];
  let mode = "ok";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (mode === "403") return new Response("forbidden", { status: 403 });
    if (mode === "404") return new Response("not found", { status: 404 });
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
    }), { status: 200 });
  };
  try {
    const client = new LLMClient({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "primary",
      fallbackModels: ["backup"],
      reasoningEffort: "high",
      modelExtraBody: {
        primary: { reasoning_effort: "" },
      },
      stageModels: {
        storyboard: { model: "sb-model", reasoningEffort: "medium", maxTokens: 24576 },
        "voice-direction": { model: "vd-model", reasoningEffort: "low" },
      },
      apiKey: "k",
      retries: 0,
    }, { logger: quietLogger() });

    await client.chat([{ role: "user", content: "sb" }], { label: "storyboard-repair" });
    await client.chat([{ role: "user", content: "vd" }], { label: "agent-voice-direction" });
    await client.chat([{ role: "user", content: "empty" }], { label: "cast" });
    assert.equal(bodies[0].model, "sb-model");
    assert.equal(bodies[0].reasoning_effort, "medium");
    assert.equal(bodies[0].max_tokens, 24576);
    assert.equal(bodies[1].model, "vd-model");
    assert.equal(bodies[1].reasoning_effort, "low");
    assert.equal("reasoning_effort" in bodies[2], false, "explicit empty extraBody reasoning_effort must be omitted");
    assert.equal(client.stageOverride("toString"), null);

    bodies.length = 0;
    mode = "403";
    await assert.rejects(() => client.json([{ role: "user", content: "x" }], { label: "cast" }), (e) => e.status === 403);
    assert.equal(bodies.length, 1, "json() must not retry 403 without response_format");

    bodies.length = 0;
    mode = "404";
    await assert.rejects(() => client.json([{ role: "user", content: "x" }], { label: "cast" }), (e) => e.status === 404);
    assert.equal(bodies.length, 2, "json() must not rerun the fallback chain on 404");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLM backoff abort rejects promptly during sleep, sends no extra request, and removes listeners", async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls++;
    return new Response("gateway boom", { status: 500 });
  };
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "k",
      timeoutMs: 5000, retries: 3,
    }, { logger: quietLogger() });
    const controller = new AbortController();
    const reason = new Error("operator cancelled job");
    // Track abort listener add/remove on this signal to verify sleep cleans up its listener on abort.
    let added = 0, removed = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = (type, fn, opts) => { if (type === "abort") added++; return origAdd(type, fn, opts); };
    controller.signal.removeEventListener = (type, fn, opts) => { if (type === "abort") removed++; return origRemove(type, fn, opts); };

    setTimeout(() => controller.abort(reason), 50);
    const t0 = Date.now();
    await assert.rejects(
      () => client.chat([{ role: "user", content: "hi" }], { signal: controller.signal }),
      (e) => e === reason,
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 350, `aborted backoff rejected in ${elapsed}ms (expected < 350ms, full backoff >= 560ms)`);
    assert.equal(calls, 1, "aborted during backoff must never issue a 2nd HTTP request");
    assert.ok(added >= 2 && removed >= 1, `abort listeners removed on settle (added=${added}, removed=${removed})`);

    // Pre-aborted signal rejects before sending any request.
    const pre = new AbortController();
    pre.abort(new Error("already aborted"));
    const before = calls;
    await assert.rejects(() => client.chat([{ role: "user", content: "hi" }], { signal: pre.signal }), /already aborted/);
    assert.equal(calls, before);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("LLM backoff applies +/-20% jitter around exponential base delay", async () => {
  const realFetch = globalThis.fetch;
  const realRandom = Math.random;
  globalThis.fetch = async () => new Response("busy", { status: 429 });
  try {
    const client = new LLMClient({
      enabled: true, baseUrl: "https://api.example.com/v1", model: "test", apiKey: "k",
      timeoutMs: 5000, retries: 1,
    }, { logger: quietLogger() });

    Math.random = () => 0; // multiplier = 0.8 -> 700 * 0.8 = 560ms
    let t0 = Date.now();
    await assert.rejects(() => client.chat([{ role: "user", content: "hi" }]));
    const lowElapsed = Date.now() - t0;

    Math.random = () => 1; // multiplier = 1.2 -> 700 * 1.2 = 840ms
    t0 = Date.now();
    await assert.rejects(() => client.chat([{ role: "user", content: "hi" }]));
    const highElapsed = Date.now() - t0;

    assert.ok(lowElapsed >= 450 && lowElapsed < 710, `low jitter elapsed ${lowElapsed}ms expected around 560ms`);
    assert.ok(highElapsed >= 730 && highElapsed < 1100, `high jitter elapsed ${highElapsed}ms expected around 840ms`);
    assert.ok(highElapsed - lowElapsed >= 150, `jitter spread ${highElapsed - lowElapsed}ms separates 0.8x from 1.2x`);
  } finally {
    globalThis.fetch = realFetch;
    Math.random = realRandom;
  }
});
