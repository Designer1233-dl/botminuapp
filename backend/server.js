const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(ROOT, "frontend");
const DATA_DIR = path.join(ROOT, "data");
const CONFIG = {
  appName: process.env.APP_NAME || "NeonDrop Raffle",
  port: Number(process.env.PORT || 3000),
  publicBaseUrl: stripTrailingSlash(process.env.PUBLIC_BASE_URL || ""),
  botUsername: process.env.BOT_USERNAME || "your_bot",
  telegramAppPath: trimSlashes(process.env.TELEGRAM_APP_PATH || "app"),
  cryptoBotUsername: process.env.CRYPTOBOT_USERNAME || "CryptoBot",
  dataFilePath: process.env.DATA_FILE_PATH
    ? path.resolve(process.env.DATA_FILE_PATH)
    : path.join(DATA_DIR, "store.json"),
  corsOrigin: process.env.CORS_ORIGIN || "*",
  autoConfirmPayments: parseBoolean(process.env.AUTO_CONFIRM_PAYMENTS, true),
};
const DATA_FILE = CONFIG.dataFilePath;

ensureDataFile();
const state = loadState();

setInterval(() => {
  autoFinalizeDueRaffles();
}, 5000);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    serveStatic(pathname, res);
  } catch (error) {
    sendJson(res, 500, { error: "internal_error", message: error.message });
  }
});

server.listen(CONFIG.port, () => {
  console.log(`${CONFIG.appName} server listening on http://localhost:${CONFIG.port}`);
});

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || "GET";

  if (method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      now: new Date().toISOString(),
      config: {
        appName: CONFIG.appName,
        publicBaseUrl: CONFIG.publicBaseUrl,
        botUsername: CONFIG.botUsername,
        telegramAppPath: CONFIG.telegramAppPath,
        autoConfirmPayments: CONFIG.autoConfirmPayments,
      },
    });
    return;
  }

  if (method === "GET" && pathname === "/api/raffles") {
    sendJson(res, 200, {
      raffles: state.raffles
        .slice()
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map(withComputedFields),
    });
    return;
  }

  if (method === "POST" && pathname === "/api/raffles") {
    const body = await readJson(req);
    const raffle = createRaffle(body);
    state.raffles.push(raffle);
    persistState();
    sendJson(res, 201, { raffle: withComputedFields(raffle) });
    return;
  }

  const paymentMatch = pathname.match(/^\/api\/payments\/([^/]+)\/confirm$/);
  if (method === "POST" && paymentMatch) {
    const paymentId = paymentMatch[1];
    const payment = state.payments.find((item) => item.id === paymentId);
    if (!payment) {
      sendJson(res, 404, { error: "payment_not_found" });
      return;
    }

    const raffle = state.raffles.find((item) => item.id === payment.raffleId);
    confirmPayment(payment, raffle);

    persistState();
    sendJson(res, 200, {
      payment,
      raffle: raffle ? withComputedFields(raffle) : null,
    });
    return;
  }

  const raffleMatch = pathname.match(/^\/api\/raffles\/([^/]+)(?:\/(.+))?$/);
  if (!raffleMatch) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }

  const raffleId = raffleMatch[1];
  const action = raffleMatch[2] || "";
  const raffle = state.raffles.find((item) => item.id === raffleId);

  if (!raffle) {
    sendJson(res, 404, { error: "raffle_not_found" });
    return;
  }

  if (method === "GET" && action === "") {
    sendJson(res, 200, { raffle: withComputedFields(raffle) });
    return;
  }

  if (method === "POST" && action === "payment-intent") {
    const payment = createPaymentIntent(raffle);
    state.payments.push(payment);
    raffle.status = "awaiting_payment";
    raffle.crypto = {
      invoiceId: payment.id,
      invoiceUrl: payment.invoiceUrl,
      status: payment.status,
    };

    if (CONFIG.autoConfirmPayments) {
      confirmPayment(payment, raffle);
    }

    persistState();
    sendJson(res, 201, { payment, raffle: withComputedFields(raffle) });
    return;
  }

  if (method === "POST" && action === "join") {
    const body = await readJson(req);
    const result = joinRaffle(raffle, body);
    persistState();
    sendJson(res, 201, {
      raffle: withComputedFields(raffle),
      participant: result.participant,
      referralLink: result.referralLink,
    });
    return;
  }

  if (method === "POST" && action === "finalize") {
    if (!raffle.drawAt) {
      sendJson(res, 400, { error: "draw_time_required" });
      return;
    }

    finalizeRaffle(raffle, {
      force: searchParams.get("force") === "1",
    });
    persistState();
    sendJson(res, 200, { raffle: withComputedFields(raffle) });
    return;
  }

  if (method === "GET" && action === "leaderboard") {
    const leaderboard = buildLeaderboard(raffle).slice(0, 20);
    sendJson(res, 200, { leaderboard });
    return;
  }

  if (method === "GET" && action === "race") {
    if (raffle.status !== "completed") {
      sendJson(res, 409, { error: "raffle_not_completed" });
      return;
    }

    sendJson(res, 200, { race: raffle.race });
    return;
  }

  sendJson(res, 404, { error: "not_found" });
}

function createRaffle(body) {
  const prizePool = Number(body.prizePool);
  const winnersCount = Number(body.winnersCount);
  const drawAt = body.drawAt;

  if (!body.title || !Number.isFinite(prizePool) || prizePool <= 0) {
    throw new Error("title and valid prizePool are required");
  }

  if (!Number.isFinite(winnersCount) || winnersCount < 1) {
    throw new Error("valid winnersCount is required");
  }

  return {
    id: crypto.randomUUID(),
    slug: randomSlug(),
    title: body.title,
    description: body.description || "",
    channel: body.channel || "",
    prizePool,
    currency: body.currency || "USDT",
    winnersCount,
    prizePerWinner: roundMoney(prizePool / winnersCount),
    drawAt,
    createdAt: new Date().toISOString(),
    status: "draft",
    adminName: body.adminName || "Admin",
    participants: [],
    winners: [],
    referrals: [],
    crypto: null,
    race: null,
  };
}

function createPaymentIntent(raffle) {
  const id = `pay_${crypto.randomUUID().slice(0, 8)}`;
  const invoiceUsername = CONFIG.cryptoBotUsername.replace(/^@/, "") || "CryptoBot";
  return {
    id,
    raffleId: raffle.id,
    amount: raffle.prizePool,
    currency: raffle.currency,
    status: "pending",
    invoiceUrl: `https://t.me/${invoiceUsername}?start=invoice-${id}`,
    createdAt: new Date().toISOString(),
  };
}

function confirmPayment(payment, raffle) {
  payment.status = "paid";
  payment.paidAt = new Date().toISOString();

  if (!raffle) {
    return;
  }

  raffle.status = "funded";
  raffle.fundedAt = payment.paidAt;
  raffle.crypto = {
    invoiceId: payment.id,
    invoiceUrl: payment.invoiceUrl,
    status: payment.status,
  };
}

function joinRaffle(raffle, body) {
  if (raffle.status !== "funded" && raffle.status !== "completed") {
    throw new Error("raffle is not active yet");
  }

  const telegramId = String(body.telegramId || "").trim();
  const username = String(body.username || "").trim();
  const displayName = String(body.displayName || username || "Player").trim();
  const refCode = String(body.ref || "").trim();

  if (!telegramId || !displayName) {
    throw new Error("telegramId and displayName are required");
  }

  const existing = raffle.participants.find((item) => item.telegramId === telegramId);
  if (existing) {
    return {
      participant: withParticipantComputed(existing, raffle),
      referralLink: buildReferralLink(raffle, existing.refCode),
    };
  }

  const participant = {
    id: crypto.randomUUID(),
    telegramId,
    username,
    displayName,
    joinedAt: new Date().toISOString(),
    refCode: `ref_${crypto.randomUUID().slice(0, 6)}`,
    invitedBy: null,
    invitesCount: 0,
    weight: 1,
  };

  if (refCode) {
    const referrer = raffle.participants.find((item) => item.refCode === refCode);
    if (referrer && referrer.telegramId !== telegramId) {
      participant.invitedBy = referrer.id;
      referrer.invitesCount += 1;
      referrer.weight = 1 + referrer.invitesCount;
      raffle.referrals.push({
        id: crypto.randomUUID(),
        referrerId: referrer.id,
        invitedId: participant.id,
        createdAt: new Date().toISOString(),
      });
    }
  }

  raffle.participants.push(participant);
  return {
    participant: withParticipantComputed(participant, raffle),
    referralLink: buildReferralLink(raffle, participant.refCode),
  };
}

function finalizeRaffle(raffle, options = {}) {
  if (raffle.status === "completed") {
    return raffle;
  }

  if (raffle.status !== "funded" && !options.force) {
    throw new Error("raffle must be funded first");
  }

  if (!options.force && new Date(raffle.drawAt).getTime() > Date.now()) {
    throw new Error("draw time has not come yet");
  }

  const pool = raffle.participants.map((item) => ({
    id: item.id,
    weight: Math.max(1, item.weight || 1),
  }));

  const winners = pickWeightedWinners(pool, Math.min(raffle.winnersCount, pool.length));
  raffle.winners = winners.map((winnerId, index) => {
    const participant = raffle.participants.find((item) => item.id === winnerId);
    return {
      place: index + 1,
      participantId: winnerId,
      displayName: participant ? participant.displayName : "Unknown",
      prize: raffle.prizePerWinner,
    };
  });

  raffle.status = "completed";
  raffle.completedAt = new Date().toISOString();
  raffle.race = buildRacePayload(raffle);
  return raffle;
}

function autoFinalizeDueRaffles() {
  let changed = false;

  for (const raffle of state.raffles) {
    if (
      raffle.status === "funded" &&
      raffle.drawAt &&
      new Date(raffle.drawAt).getTime() <= Date.now()
    ) {
      finalizeRaffle(raffle, { force: true });
      changed = true;
    }
  }

  if (changed) {
    persistState();
  }
}

function buildRacePayload(raffle) {
  const sortedParticipants = buildLeaderboard(raffle);
  const finalists = sortedParticipants.slice(0, Math.min(18, sortedParticipants.length));
  const winnerOrder = raffle.winners.map((item) => item.participantId);
  const baseDuration = 9800;

  const racers = finalists.map((participant, index) => {
    const winnerIndex = winnerOrder.indexOf(participant.id);
    const isWinner = winnerIndex !== -1;
    const lane = index;
    const duration = isWinner
      ? 6200 + winnerIndex * 650
      : baseDuration + index * 180 + Math.round(Math.random() * 900);

    return {
      id: participant.id,
      displayName: participant.displayName,
      invitesCount: participant.invitesCount,
      chanceWeight: participant.weight,
      isWinner,
      finishPlace: isWinner ? winnerIndex + 1 : null,
      lane,
      color: pickColor(index),
      seed: hashNumber(`${raffle.id}:${participant.id}`),
      duration,
    };
  });

  return {
    raffleId: raffle.id,
    title: raffle.title,
    winnersCount: raffle.winnersCount,
    prizePerWinner: raffle.prizePerWinner,
    racers,
    obstacles: buildObstacles(finalists.length),
    generatedAt: new Date().toISOString(),
  };
}

function buildObstacles(racersCount) {
  const obstacles = [];
  const rows = Math.max(5, Math.ceil(racersCount / 3));

  for (let row = 0; row < rows; row += 1) {
    const count = row % 2 === 0 ? 4 : 5;
    for (let col = 0; col < count; col += 1) {
      obstacles.push({
        x: 110 + col * 90 + (row % 2 ? 40 : 0),
        y: 100 + row * 72,
        r: 10 + ((row + col) % 3),
      });
    }
  }

  return obstacles;
}

function buildLeaderboard(raffle) {
  return raffle.participants
    .map((item) => withParticipantComputed(item, raffle))
    .sort((a, b) => b.weight - a.weight || b.invitesCount - a.invitesCount);
}

function withParticipantComputed(participant, raffle) {
  const totalWeight = raffle.participants.reduce(
    (sum, item) => sum + Math.max(1, item.weight || 1),
    0
  );
  const participantWeight = Math.max(1, participant.weight || 1);

  return {
    ...participant,
    chancePercent: totalWeight ? Number(((participantWeight / totalWeight) * 100).toFixed(2)) : 0,
  };
}

function withComputedFields(raffle) {
  return {
    ...raffle,
    participantCount: raffle.participants.length,
    totalWeight: raffle.participants.reduce(
      (sum, item) => sum + Math.max(1, item.weight || 1),
      0
    ),
    inviteCount: raffle.referrals.length,
    publicLink: buildMiniAppLink(`raffle_${raffle.slug}`),
    leaderboard: buildLeaderboard(raffle).slice(0, 8),
  };
}

function pickWeightedWinners(pool, count) {
  const winners = [];
  const available = pool.slice();

  while (available.length && winners.length < count) {
    const total = available.reduce((sum, item) => sum + item.weight, 0);
    let cursor = Math.random() * total;
    let selectedIndex = 0;

    for (let index = 0; index < available.length; index += 1) {
      cursor -= available[index].weight;
      if (cursor <= 0) {
        selectedIndex = index;
        break;
      }
    }

    winners.push(available[selectedIndex].id);
    available.splice(selectedIndex, 1);
  }

  return winners;
}

function buildReferralLink(raffle, refCode) {
  return buildMiniAppLink(`raffle_${raffle.slug}_${refCode}`);
}

function pickColor(index) {
  const palette = ["#52f2ff", "#ff4fd8", "#c8ff5c", "#ffd56f", "#8f7cff", "#ff7a59"];
  return palette[index % palette.length];
}

function hashNumber(text) {
  const hash = crypto.createHash("sha1").update(text).digest("hex");
  return parseInt(hash.slice(0, 8), 16);
}

function serveStatic(pathname, res) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(FRONTEND_DIR, requested));

  if (!filePath.startsWith(FRONTEND_DIR)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (error, file) => {
    if (error) {
      sendText(res, 404, "Not found");
      return;
    }

    res.writeHead(200, { "Content-Type": getContentType(filePath) });
    res.end(file);
  });
}

function getContentType(filePath) {
  const ext = path.extname(filePath);
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
    }[ext] || "application/octet-stream"
  );
}

function ensureDataFile() {
  const dataDir = path.dirname(DATA_FILE);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(
      DATA_FILE,
      JSON.stringify(
        {
          raffles: [],
          payments: [],
        },
        null,
        2
      )
    );
  }
}

function loadState() {
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function persistState() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";

    req.on("data", (chunk) => {
      raw += chunk;
    });

    req.on("end", () => {
      if (!raw) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error("invalid_json"));
      }
    });

    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": CONFIG.corsOrigin,
  });
  res.end(JSON.stringify(payload, null, 2));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function randomSlug() {
  return crypto.randomBytes(4).toString("hex");
}

function roundMoney(value) {
  return Math.round(value * 100) / 100;
}

function buildMiniAppLink(startapp) {
  if (CONFIG.publicBaseUrl) {
    return `${CONFIG.publicBaseUrl}?startapp=${encodeURIComponent(startapp)}`;
  }

  const botUsername = CONFIG.botUsername.replace(/^@/, "") || "your_bot";
  const appPath = CONFIG.telegramAppPath ? `/${CONFIG.telegramAppPath}` : "";
  return `https://t.me/${botUsername}${appPath}?startapp=${encodeURIComponent(startapp)}`;
}

function stripTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function trimSlashes(value) {
  return String(value || "").replace(/^\/+|\/+$/g, "");
}

function parseBoolean(value, fallback) {
  if (value == null || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}
