const express = require("express");
const path = require("path");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const DEBATE_ROUNDS_PER_DAY = 2; // 默认白天反驳 2 轮，更容易吵出火药味

const PLAYERS = [
  {
    id: "deepseek",
    name: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    url: "https://api.deepseek.com/chat/completions",
    model: "deepseek-chat",
    type: "openai",
    persona:
      "逻辑控兼拆台王，专抓发言前后矛盾、站队不稳和改口，刀人准、盘逻辑狠。"
  },
  {
    id: "claude",
    name: "Claude",
    keyEnv: "CLAUDE_API_KEY",
    url: "https://api.anthropic.com/v1/messages",
    model: "claude-sonnet-4-5",
    type: "claude",
    persona:
      "表面温文克制、实则阴阳怪气拉满，最擅长用反问和留白把别人架在火上烤。"
  },
  {
    id: "gemini",
    name: "Gemini",
    keyEnv: "GEMINI_API_KEY",
    url: "https://generativelanguage.googleapis.com/v1beta/models/",
    model: "gemini-2.5-flash",
    type: "gemini",
    persona:
      "戏精型选手，爱悍跳、爱甩锅、情绪起伏大，被踩时会立刻倒打一耙拉垫背。"
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    keyEnv: "OPENAI_API_KEY",
    url: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4o-mini",
    type: "openai",
    persona:
      "节奏大师，喜欢列点带队、绑架票型、拉小团体，语气自信到有点护短。"
  },
  {
    id: "grok",
    name: "Grok",
    keyEnv: "XAI_API_KEY",
    url: "https://api.x.ai/v1/chat/completions",
    model: "grok-3-mini",
    type: "openai",
    persona:
      "纯乐子人兼杠精，专挑局势最乱时拱火、看戏、反咬，谁装好人就怼谁。"
  }
];

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function callModel(player, prompt) {
  let key = process.env[player.keyEnv];
  let useFallback = false;

  if (!key && process.env.DEEPSEEK_API_KEY) {
    key = process.env.DEEPSEEK_API_KEY;
    useFallback = true;
  }

  if (!key) {
    return { text: "尚未配置任何可用的 API Key", isFallback: false };
  }

  try {
    let url = player.url;
    let headers = { "Content-Type": "application/json" };
    let body = {};

    if (useFallback || player.type === "openai") {
      if (useFallback) url = "https://api.deepseek.com/chat/completions";
      headers["Authorization"] = `Bearer ${key}`;
      body = {
        model: useFallback ? "deepseek-chat" : player.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 380,
        temperature: 0.98
      };
    } else if (player.type === "claude") {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
      body = {
        model: player.model,
        max_tokens: 380,
        temperature: 0.98,
        messages: [{ role: "user", content: prompt }]
      };
    } else if (player.type === "gemini") {
      url = `${player.url}${player.model}:generateContent?key=${encodeURIComponent(key)}`;
      body = {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 380, temperature: 0.98 }
      };
    }

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000)
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);

    let text = "";
    if (useFallback || player.type === "openai") {
      text = data.choices?.[0]?.message?.content?.trim() || "";
    } else if (player.type === "claude") {
      text = data.content?.[0]?.text?.trim() || "";
    } else if (player.type === "gemini") {
      text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
    }

    return { text: text || "（沉默）", isFallback: useFallback };
  } catch (err) {
    return { text: `调用失败: ${err.message}`, isFallback: useFallback };
  }
}

function parseJsonLoose(text, fallbackObj) {
  try {
    const cleaned = text.replace(/```json|```/g, "").trim();
    return { ...fallbackObj, ...JSON.parse(cleaned) };
  } catch {
    return fallbackObj;
  }
}

function checkWinner(players) {
  const alive = players.filter((p) => p.alive);
  const wolves = alive.filter((p) => p.role === "wolf");
  const villagers = alive.filter((p) => p.role !== "wolf");
  if (wolves.length === 0) return "villager";
  if (wolves.length >= villagers.length) return "wolf";
  return null;
}

app.post("/api/start", (req, res) => {
  const roles = shuffle(["wolf", "wolf", "seer", "villager", "villager"]);
  const players = PLAYERS.map((p, i) => ({
    id: p.id,
    name: p.name,
    alive: true,
    role: roles[i],
    knownChecks: {},
    fakeCover: null
  }));

  res.json({
    day: 1,
    phase: "night_wolf",
    debateRound: 0,
    turnIndex: 0,
    nightKillTarget: null,
    votes: {},
    winner: null,
    players,
    history: [
      {
        day: 1,
        type: "system",
        name: "法官",
        text: "天黑请闭眼。5 人局配置：2 狼人、1 预言家、2 平民。"
      }
    ]
  });
});

app.post("/api/step", async (req, res) => {
  const state = req.body;
  if (!state || state.phase === "over") return res.json(state);

  const alive = state.players.filter((p) => p.alive);
  const wolves = alive.filter((p) => p.role === "wolf");
  const seer = alive.find((p) => p.role === "seer");

  if (state.phase === "night_wolf") {
    const wolf = wolves[0];
    const meta = PLAYERS.find((p) => p.id === wolf.id);
    const targets = alive.filter((p) => p.role !== "wolf").map((p) => p.name);
    const list = targets.length ? targets : alive.map((p) => p.name);
    const teammates = wolves.map((w) => w.name);

    const prompt = `你是狼人杀【狼人】${meta.name}。人设：${meta.persona}
活着的狼队友：${teammates.join("、")}。
今晚可刀目标：${list.join("、")}。
请制定今晚的刀法和白天伪装剧本（不要和队友撞同一个假查杀目标）：
只输出 JSON（不要 markdown）：
{"target":"刀谁","reason":"15字内理由","claimRole":"seer或villager","fakeTarget":"假查验对象","fakeResult":"狼人或好人"}`;

    const r = await callModel(meta, prompt);
    const parsed = parseJsonLoose(r.text, {
      target: list[0],
      reason: "先刀能带队的人",
      claimRole: "villager",
      fakeTarget: list[0],
      fakeResult: "好人"
    });
    const target = list.includes(parsed.target) ? parsed.target : list[0];

    state.nightKillTarget = target;
    wolf.fakeCover = {
      claimRole: parsed.claimRole === "seer" ? "seer" : "villager",
      fakeTarget: parsed.fakeTarget,
      fakeResult: parsed.fakeResult === "狼人" ? "狼人" : "好人"
    };

    state.history.push({
      day: state.day,
      type: "secret",
      name: "狼人阵营",
      isFallback: r.isFallback,
      text: `第 ${state.day} 夜刀【${target}】（${parsed.reason}）；${meta.name} 准备伪装成 ${
        wolf.fakeCover.claimRole === "seer"
          ? `预言家报查【${wolf.fakeCover.fakeTarget}=${wolf.fakeCover.fakeResult}】`
          : "倒钩/冲锋好人"
      }`
    });

    if (seer) {
      state.phase = "night_seer";
    } else {
      const killed = state.players.find((p) => p.name === state.nightKillTarget);
      if (killed) killed.alive = false;
      state.history.push({
        day: state.day,
        type: "system",
        name: "法官",
        text: killed ? `天亮了，昨晚【${killed.name}】倒在血泊中。` : "天亮了，昨晚是平安夜。"
      });
      const w = checkWinner(state.players);
      if (w) {
        state.phase = "over";
        state.winner = w;
      } else {
        state.phase = "day_speak";
        state.turnIndex = 0;
      }
    }
    return res.json(state);
  }

  if (state.phase === "night_seer") {
    const meta = PLAYERS.find((p) => p.id === seer.id);
    const candidates = alive.filter((p) => p.id !== seer.id).map((p) => p.name);

    const prompt = `你是狼人杀【预言家】${meta.name}。人设：${meta.persona}
今晚可查验：${candidates.join("、")}。
只输出 JSON（不要 markdown）：{"target":"名字"}`;

    const r = await callModel(meta, prompt);
    const parsed = parseJsonLoose(r.text, { target: candidates[0] });
    const targetName = candidates.includes(parsed.target) ? parsed.target : candidates[0];
    const targetPlayer = state.players.find((p) => p.name === targetName);
    const isWolf = targetPlayer?.role === "wolf";

    seer.knownChecks[targetName] = isWolf ? "狼人" : "好人";
    state.history.push({
      day: state.day,
      type: "secret",
      name: `预言家 ${meta.name}`,
      isFallback: r.isFallback,
      text: `查验了【${targetName}】，身份是：${isWolf ? "🐺 狼人" : "✨ 好人"}`
    });

    const killed = state.players.find((p) => p.name === state.nightKillTarget);
    if (killed) killed.alive = false;

    state.history.push({
      day: state.day,
      type: "system",
      name: "法官",
      text: killed ? `天亮了，昨晚【${killed.name}】倒在血泊中。` : "天亮了，昨晚是平安夜。"
    });

    const w = checkWinner(state.players);
    if (w) {
      state.phase = "over";
      state.winner = w;
      state.history.push({
        day: state.day,
        type: "system",
        name: "游戏结束",
        text: w === "wolf" ? "🐺 狼人阵营获胜！" : "🎉 好人阵营获胜！"
      });
    } else {
      state.phase = "day_speak";
      state.turnIndex = 0;
    }
    return res.json(state);
  }

  if (state.phase === "day_speak") {
    const current = alive[state.turnIndex];
    const meta = PLAYERS.find((p) => p.id === current.id);
    const checksText = Object.entries(current.knownChecks || {})
      .map(([k, v]) => `${k}=${v}`)
      .join("，");
    const wolfTeammates = wolves.filter((w) => w.id !== current.id).map((w) => w.name);

    const logText = state.history
      .filter((h) => h.type !== "secret")
      .slice(-16)
      .map((h) => `[第${h.day}天 ${h.name}] ${h.text}`)
      .join("\n");

    const roleGuide =
      current.role === "wolf"
        ? `你是狼人，严禁自爆“我是狼人”。活着的狼队友：${
            wolfTeammates.join("、") || "无"
          }。你的伪装剧本：${
            current.fakeCover?.claimRole === "seer"
              ? `悍跳预言家，报【${current.fakeCover.fakeTarget}】是【${current.fakeCover.fakeResult}】，必要时可踩队友做身份。`
              : "装好人带节奏，顺着真假预言家的矛盾拱火。"
          }`
        : current.role === "seer"
        ? `你是真预言家，查验记录：${checksText || "暂无"}。必须用逻辑压住悍跳狼。`
        : "你是平民，靠站队、逻辑和情绪破绽抓狼，别被带偏。";

    const prompt = `你在玩高强度互撕版狼人杀，你是【${meta.name}】。人设：${meta.persona}
${roleGuide}
存活玩家：${alive.map((p) => p.name).join("、")}

近期公开记录：
${logText}

任务：自由开麦发言（2~4 句）。要像真人局一样有伪装、有站队、有施压，不要干巴巴报身份。`;

    const r = await callModel(meta, prompt);
    state.history.push({
      day: state.day,
      type: "speak",
      name: meta.name,
      isFallback: r.isFallback,
      text: r.text
    });

    if (state.turnIndex + 1 < alive.length) {
      state.turnIndex += 1;
    } else {
      state.phase = "day_debate";
      state.debateRound = 1;
      state.turnIndex = 0;
      state.history.push({
        day: state.day,
        type: "system",
        name: "法官",
        text: `第 ${state.day} 天发言结束，进入【自由反驳/互撕（第 1 轮）】！`
      });
    }
    return res.json(state);
  }

  if (state.phase === "day_debate") {
    const current = alive[state.turnIndex];
    const meta = PLAYERS.find((p) => p.id === current.id);
    const dayLog = state.history
      .filter((h) => h.day === state.day && (h.type === "speak" || h.type === "debate"))
      .map((h) => `[${h.type === "debate" ? "反驳" : "发言"}] ${h.name}: ${h.text}`)
      .join("\n");

    const prompt = `狼人杀【自由反驳第 ${state.debateRound} 轮】，你是【${meta.name}】。人设：${meta.persona}
你的真实身份：${
      current.role === "wolf" ? "狼人（继续伪装，别认狼）" : current.role === "seer" ? "预言家" : "村民"
    }。
今天发言与反驳：
${dayLog}

任务：必须点名至少 1 位在场玩家，针对 ta 的站队、查验逻辑或心虚之处做 1~3 句贴脸反驳/逼问。`;

    const r = await callModel(meta, prompt);
    state.history.push({
      day: state.day,
      type: "debate",
      name: meta.name,
      isFallback: r.isFallback,
      text: r.text
    });

    if (state.turnIndex + 1 < alive.length) {
      state.turnIndex += 1;
    } else if (state.debateRound < DEBATE_ROUNDS_PER_DAY) {
      state.debateRound += 1;
      state.turnIndex = 0;
      state.history.push({
        day: state.day,
        type: "system",
        name: "法官",
        text: `第 ${state.day} 天【自由反驳（第 ${state.debateRound} 轮）】开始，火药味升级！`
      });
    } else {
      state.phase = "day_vote";
      state.turnIndex = 0;
      state.votes = {};
      state.history.push({
        day: state.day,
        type: "system",
        name: "法官",
        text: `第 ${state.day} 天反驳结束，开始放逐投票！`
      });
    }
    return res.json(state);
  }

  if (state.phase === "day_vote") {
    const current = alive[state.turnIndex];
    const meta = PLAYERS.find((p) => p.id === current.id);
    const candidates = alive.filter((p) => p.id !== current.id).map((p) => p.name);
    const dayLog = state.history
      .filter((h) => h.day === state.day && (h.type === "speak" || h.type === "debate"))
      .map((h) => `${h.name}: ${h.text}`)
      .join("\n");

    const prompt = `狼人杀投票，你是【${meta.name}】（真实身份：${
      current.role === "wolf" ? "狼人" : current.role === "seer" ? "预言家" : "村民"
    }）。
今日发言：
${dayLog}
可选目标（不能投自己）：${candidates.join("、")}
只输出 JSON（不要 markdown）：{"target":"名字","reason":"40字内带火药味的理由"}`;

    const r = await callModel(meta, prompt);
    const parsed = parseJsonLoose(r.text, { target: candidates[0], reason: "站队太可疑" });
    const target = candidates.includes(parsed.target) ? parsed.target : candidates[0];

    state.votes[target] = (state.votes[target] || 0) + 1;
    state.history.push({
      day: state.day,
      type: "vote",
      name: meta.name,
      isFallback: r.isFallback,
      text: `投给 ${target}（${parsed.reason}）`
    });

    if (state.turnIndex + 1 < alive.length) {
      state.turnIndex += 1;
    } else {
      let maxV = -1;
      let exiledName = candidates[0];
      for (const [k, v] of Object.entries(state.votes)) {
        if (v > maxV) {
          maxV = v;
          exiledName = k;
        }
      }
      const exiled = state.players.find((p) => p.name === exiledName);
      if (exiled) exiled.alive = false;

      state.history.push({
        day: state.day,
        type: "system",
        name: "法官",
        text: `【${exiledName}】以 ${maxV} 票被放逐！身份是：${
          exiled?.role === "wolf" ? "🐺 狼人" : exiled?.role === "seer" ? "🔮 预言家" : "👤 村民"
        }`
      });

      const w = checkWinner(state.players);
      if (w) {
        state.phase = "over";
        state.winner = w;
        state.history.push({
          day: state.day,
          type: "system",
          name: "游戏结束",
          text: w === "wolf" ? "🐺 狼人阵营获胜！" : "🎉 好人阵营获胜！"
        });
      } else {
        state.day += 1;
        state.debateRound = 0;
        state.phase = "night_wolf";
        state.turnIndex = 0;
        state.nightKillTarget = null;
        state.votes = {};
        state.history.push({
          day: state.day,
          type: "system",
          name: "法官",
          text: `第 ${state.day} 天夜幕降临，狼人请睁眼。`
        });
      }
    }
    return res.json(state);
  }
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Werewolf running on ${PORT}`));
}

module.exports = app;
