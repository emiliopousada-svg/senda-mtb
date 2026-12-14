// Utilidades de grupos. Se cargan con require() desde dentro de cada handler de groups.pb.js.
const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;
const SAFE_INVITE_RE = /^[A-Z0-9]{12}$/;
let sharedGeoDistance = null;

function geoDistanceMeters(from, to) {
    if (!sharedGeoDistance) {
        const helperPath = typeof __hooks !== "undefined"
            ? `${__hooks}/geo_distance_utils.js`
            : "./geo_distance_utils.js";
        sharedGeoDistance = require(helperPath).distanceMeters;
    }
    return sharedGeoDistance(from, to);
}

function clientError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    error.clientMessage = message;
    return error;
}

function bindGroupBody(e, body) {
    try {
        e.bindBody(body);
    } catch (_) {
        throw clientError("El cuerpo de la solicitud no es válido.");
    }
}

function groupsHandleError(e, err, fallback, operation) {
    const clientMessage = err && typeof err.clientMessage === "string" ? err.clientMessage : "";
    const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599
        ? err.status
        : clientMessage ? 400 : 500;
    if (status >= 500) {
        console.log(`[groups/${operation}] Unexpected failure:`, err);
    } else if (operation === "rankings/share" && clientMessage) {
        console.log("[groups/rankings/share] Request rejected:", status, clientMessage);
    }
    return e.json(status, { message: clientMessage || fallback });
}

function requireSafeValue(value, label, pattern = SAFE_ID_RE) {
    const str = String(value ?? "").trim();
    if (!str || !pattern.test(str)) {
        throw clientError(`${label} inválido`);
    }
    return str;
}

function requireNickname(value) {
    const nickname = String(value || "").trim().slice(0, 32);
    if (!nickname) throw clientError("Añade un apodo a tu cuenta para que los miembros del grupo puedan identificarte.");
    return nickname;
}

function requireVerifiedCommunityUser(user) {
    if (!user || !user.getBool("verified")) {
        throw clientError("Verifica tu correo electrónico para participar en la comunidad.", 403);
    }
    return user;
}

function safeMembership(groupId, userId, app = $app) {
    const safeGroupId = requireSafeValue(groupId, "groupId");
    const safeUserId = requireSafeValue(userId, "userId");
    return app.findRecordsByFilter("mtb_group_members", "group = {:group} && user = {:user}", "", 1, 0, { group: safeGroupId, user: safeUserId });
}

function findRecordsByIds(app, collection, ids) {
    const uniqueIds = Array.from(new Set(ids.map(id => requireSafeValue(id, "id"))));
    const records = [];
    const batchSize = 100;
    for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
        const batch = uniqueIds.slice(offset, offset + batchSize);
        const params = {};
        const clauses = batch.map((id, index) => {
            const key = `id${index}`;
            params[key] = id;
            return `id = {:${key}}`;
        });
        records.push(...app.findRecordsByFilter(collection, clauses.join(" || "), "", batch.length, 0, params));
    }
    return records;
}

function findAllRecordsByFilter(collection, filter, sort, app = $app, params = {}) {
    const records = [];
    const pageSize = 200;
    let offset = 0;
    while (true) {
        const page = app.findRecordsByFilter(collection, filter, sort, pageSize, offset, params);
        records.push(...page);
        if (page.length < pageSize) return records;
        offset += page.length;
    }
}

function deleteAllRecordsByFilter(collection, filter, app = $app, params = {}) {
    const batchSize = 200;
    let deleted = 0;
    while (true) {
        const batch = app.findRecordsByFilter(collection, filter, "", batchSize, 0, params);
        if (!batch.length) return deleted;
        for (const record of batch) {
            app.delete(record);
            deleted++;
        }
    }
}

const SEASON_DURATION_DAYS = 28;
const SEASON_DURATION_MS = SEASON_DURATION_DAYS * 24 * 60 * 60 * 1000;
const LEAGUE_EPOCH_MS = Date.UTC(2026, 0, 5); // Lunes 5 de enero de 2026 (origen de temporadas)
const REVIEW_SPEED_KMH = 72;
const REVIEW_AVERAGE_SPEED_KMH = 45;
const REVIEW_DISTANCE_KM = 250;
const REVIEW_ELEVATION_GAIN_M = 6000;
const DUEL_SUBMISSION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function getSeasonInfo(timestampMs = Date.now()) {
    const time = Number.isFinite(Number(timestampMs)) ? Number(timestampMs) : Date.now();
    const elapsed = Math.max(0, time - LEAGUE_EPOCH_MS);
    const seasonNumber = Math.floor(elapsed / SEASON_DURATION_MS) + 1;
    const startMs = LEAGUE_EPOCH_MS + (seasonNumber - 1) * SEASON_DURATION_MS;
    const endMs = startMs + SEASON_DURATION_MS - 1;
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    const currentWeek = Math.min(4, Math.floor((time - startMs) / weekMs) + 1);
    const daysRemaining = Math.max(0, Math.ceil((endMs - time) / (24 * 60 * 60 * 1000)));

    return {
        seasonNumber,
        currentWeek,
        daysRemaining,
        startMs,
        endMs,
        startDate: new Date(startMs).toISOString().slice(0, 10),
        endDate: new Date(endMs).toISOString().slice(0, 10)
    };
}

function calculateActivityPoints(distanceKm, movingTimeSec, elevationGain) {
    const dist = Number(distanceKm);
    const time = Number(movingTimeSec);
    const elev = Number(elevationGain);
    if (!Number.isFinite(dist) || dist <= 0) return 0;

    // 1 pt por cada km recorrido (hasta 200 km por actividad)
    const distancePoints = Math.min(200, dist);

    // 1 pt por cada 50 m de desnivel positivo
    const elevationPoints = Number.isFinite(elev) && elev > 0 ? Math.floor(elev / 50) : 0;

    // 1 pt por cada 15 min en movimiento (900 s)
    const timePoints = Number.isFinite(time) && time > 0 ? Math.floor(time / 900) : 0;

    // Bonus de constancia: 10 pts si la salida es de al menos 10 km o 30 min
    const consistencyBonus = (dist >= 10 || (Number.isFinite(time) && time >= 1800)) ? 10 : 0;

    return Math.round(distancePoints + elevationPoints + timePoints + consistencyBonus);
}

function trackPointTimeMs(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
    if (typeof value !== "string" || !value.trim()) return NaN;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
}

function firstTrackTimestampMs(track) {
    const points = Array.isArray(track) ? track : track && track.points;
    if (!Array.isArray(points)) return NaN;

    for (const point of points) {
        if (!Array.isArray(point) || point.length < 4) continue;
        const timestamp = trackPointTimeMs(point[3]);
        if (Number.isFinite(timestamp) && timestamp > 0
            && Number.isFinite(new Date(timestamp).getTime())) {
            return timestamp;
        }
    }
    return NaN;
}

function calculateGroupActivityMetrics(track) {
    const points = Array.isArray(track) ? track : track && track.points;
    if (!Array.isArray(points) || points.length < 2) {
        throw clientError("El trazado sincronizado no contiene suficientes puntos.");
    }

    const elevationWindow = [];
    let previous = null;
    let elevationReference = null;
    let distanceMeters = 0;
    let movingTimeSec = 0;
    let maxSpeedKmh = 0;
    let elevationGain = 0;
    const reviewReasons = new Set();

    const resetElevation = () => {
        elevationWindow.length = 0;
        elevationReference = null;
    };
    const addElevation = value => {
        if (value == null || value === "") {
            resetElevation();
            return;
        }
        const altitude = Number(value);
        if (!Number.isFinite(altitude) || altitude < -500 || altitude > 9000) {
            if (value !== "" && value != null) reviewReasons.add("Lecturas de altitud fuera de rango");
            resetElevation();
            return;
        }
        elevationWindow.push(altitude);
        if (elevationWindow.length > 5) elevationWindow.shift();
        const sorted = elevationWindow.slice().sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        const smoothed = sorted.length % 2
            ? sorted[middle]
            : (sorted[middle - 1] + sorted[middle]) / 2;
        if (elevationReference === null) {
            elevationReference = smoothed;
        } else if (smoothed - elevationReference >= 3) {
            elevationGain += smoothed - elevationReference;
            elevationReference = smoothed;
        } else if (elevationReference - smoothed >= 3) {
            elevationReference = smoothed;
        }
    };
    for (const point of points) {
        if (!Array.isArray(point) || point.length < 2) {
            throw clientError("El trazado sincronizado contiene un punto no válido.");
        }
        const lat = Number(point[0]);
        const lon = Number(point[1]);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90
            || !Number.isFinite(lon) || lon < -180 || lon > 180) {
            throw clientError("El trazado sincronizado contiene coordenadas no válidas.");
        }

        if (point[5] === 1) {
            previous = null;
            resetElevation();
        }
        addElevation(point[2]);

        if (previous) {
            const legMeters = geoDistanceMeters(
                [previous.lat, previous.lon],
                [lat, lon]
            );
            const timeMs = trackPointTimeMs(point[3]);
            const elapsedSec = (timeMs - previous.timeMs) / 1000;
            const hasValidDelta = Number.isFinite(elapsedSec) && elapsedSec > 0;

            if ((hasValidDelta && legMeters / elapsedSec > 25)
                || (!hasValidDelta && legMeters > 1000)) {
                reviewReasons.add("Saltos GPS descartados durante el cálculo");
                previous = null;
                resetElevation();
            } else {
                distanceMeters += legMeters;
                if (hasValidDelta) {
                    const speedKmh = legMeters / elapsedSec * 3.6;
                    maxSpeedKmh = Math.max(maxSpeedKmh, speedKmh);
                    if (speedKmh >= 1.8) movingTimeSec += elapsedSec;
                }
                previous = { lat, lon, timeMs };
            }
        } else {
            previous = { lat, lon, timeMs: trackPointTimeMs(point[3]) };
        }
    }

    const distanceKm = distanceMeters / 1000;
    if (!Number.isFinite(distanceKm) || distanceKm <= 0 || !Number.isFinite(movingTimeSec) || movingTimeSec <= 0) {
        throw clientError("El trazado sincronizado no permite calcular una actividad válida.");
    }
    if (distanceKm > 1000 || movingTimeSec > 604800 || maxSpeedKmh > 150 || elevationGain > 10000) {
        throw clientError("Las métricas calculadas superan los límites permitidos.");
    }
    if (distanceKm * 1000 / movingTimeSec > 25) {
        throw clientError("La velocidad media calculada no es plausible.");
    }

    if (maxSpeedKmh >= REVIEW_SPEED_KMH) reviewReasons.add("Velocidad punta superior a 72 km/h");
    if (distanceKm * 3600 / movingTimeSec >= REVIEW_AVERAGE_SPEED_KMH) {
        reviewReasons.add("Velocidad media superior a 45 km/h");
    }
    if (distanceKm >= REVIEW_DISTANCE_KM) reviewReasons.add("Distancia superior a 250 km");
    if (elevationGain >= REVIEW_ELEVATION_GAIN_M) reviewReasons.add("Desnivel superior a 6000 m");

    return {
        distanceKm,
        movingTimeSec: Math.round(movingTimeSec),
        maxSpeedKmh,
        elevationGain,
        reviewReasons: Array.from(reviewReasons)
    };
}

function getEntryValue(entry, field, isNumeric = false) {
    if (entry && typeof entry.getFloat === "function" && isNumeric) return entry.getFloat(field);
    if (entry && typeof entry.getString === "function" && !isNumeric) return entry.getString(field);
    if (isNumeric) return Number(entry && entry[field]) || 0;
    return String((entry && entry[field]) || "");
}

function entryIsRankable(entry) {
    const reviewStatus = getEntryValue(entry, "reviewStatus", false);
    return reviewStatus === "" || reviewStatus === "approved";
}

function recordGroupDuelAttempt(app, details) {
    const nowMs = Number(details && details.nowMs) || Date.now();
    const activityAtMs = Number(details && details.activityAtMs);
    if (!details || !Number.isFinite(activityAtMs)) return 0;
    const duels = findAllRecordsByFilter(
        "mtb_group_duels",
        'group = {:group} && segment = {:segment} && status = "active"',
        "",
        app,
        { group: details.groupId, segment: details.segmentId }
    );
    let recorded = 0;
    for (const duel of duels) {
        const owner = duel.getString("challenger") === details.ownerId
            || duel.getString("opponent") === details.ownerId;
        const startsAtMs = Date.parse(duel.getString("startsAt"));
        const endsAtMs = Date.parse(duel.getString("endsAt"));
        if (!owner || !Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs)
            || activityAtMs < startsAtMs || activityAtMs > endsAtMs
            || nowMs > endsAtMs + DUEL_SUBMISSION_GRACE_MS) continue;

        const exists = app.findRecordsByFilter(
            "mtb_group_duel_attempts",
            "duel = {:duel} && owner = {:owner} && sourceRoute = {:sourceRoute}",
            "",
            1,
            0,
            { duel: duel.id, owner: details.ownerId, sourceRoute: details.sourceRouteId }
        );
        if (exists.length) continue;

        const attempt = new Record(app.findCollectionByNameOrId("mtb_group_duel_attempts"));
        attempt.set("duel", duel.id);
        attempt.set("owner", details.ownerId);
        attempt.set("sourceRoute", details.sourceRouteId);
        attempt.set("activityAt", new Date(activityAtMs).toISOString());
        attempt.set("elapsedSeconds", details.elapsedSeconds);
        app.save(attempt);
        recorded++;
    }
    return recorded;
}

// activityAt contiene la primera marca temporal del track; los registros históricos
// recurren a la fecha de sincronización y, finalmente, al clientId.
const MIN_ACTIVITY_MS = Date.UTC(2020, 0, 1);
function entryTimeMs(entry, nowMs = Date.now()) {
    const activityAt = getEntryValue(entry, "activityAt", false);
    if (activityAt) {
        const timestamp = Date.parse(String(activityAt).replace(" ", "T"));
        return Number.isFinite(timestamp) ? timestamp : NaN;
    }
    const routeSyncedAt = getEntryValue(entry, "routeSyncedAt", false);
    if (routeSyncedAt) {
        const timestamp = Date.parse(String(routeSyncedAt).replace(" ", "T"));
        return Number.isFinite(timestamp) ? timestamp : NaN;
    }
    const clientId = getEntryValue(entry, "clientId", true);
    if (Number.isFinite(clientId) && clientId >= MIN_ACTIVITY_MS && clientId <= nowMs + 24 * 60 * 60 * 1000) {
        return clientId;
    }
    const created = Date.parse(String(getEntryValue(entry, "created", false)).replace(" ", "T"));
    return Number.isFinite(created) ? created : NaN;
}

function groupRankingSummaryFromEntries(entries, options = {}) {
    const season = options.season || null;
    const rankings = {};
    if (!Array.isArray(entries)) return rankings;

    entries.forEach((entry) => {
        if (!entryIsRankable(entry)) return;
        if (season) {
            const entryTime = entryTimeMs(entry);
            if (!Number.isFinite(entryTime) || entryTime < season.startMs || entryTime > season.endMs) return;
        }

        const owner = getEntryValue(entry, "owner", false);
        if (!owner) return;

        const ranking = rankings[owner] || {
            maxDistanceKm: 0,
            distanceMovingTimeSec: 0,
            maxElevationGainM: 0,
            bestMovingTimeSec: 0,
            maxSpeedKmh: 0,
            activityCount: 0,
            totalDistanceKm: 0,
            totalElevationM: 0,
            leaguePoints: 0
        };

        const distanceKm = getEntryValue(entry, "distanceKm", true);
        const movingTimeSec = getEntryValue(entry, "movingTimeSec", true);
        const maxSpeedKmh = getEntryValue(entry, "maxSpeedKmh", true);
        const elevationGain = getEntryValue(entry, "elevationGain", true);

        if (distanceKm > ranking.maxDistanceKm) {
            ranking.maxDistanceKm = distanceKm;
            ranking.distanceMovingTimeSec = movingTimeSec;
        }
        if (elevationGain > ranking.maxElevationGainM) {
            ranking.maxElevationGainM = elevationGain;
        }
        if (movingTimeSec > ranking.bestMovingTimeSec) {
            ranking.bestMovingTimeSec = movingTimeSec;
        }
        if (maxSpeedKmh > ranking.maxSpeedKmh) {
            ranking.maxSpeedKmh = maxSpeedKmh;
        }

        ranking.activityCount++;
        ranking.totalDistanceKm += distanceKm;
        ranking.totalElevationM += elevationGain;
        ranking.leaguePoints += calculateActivityPoints(distanceKm, movingTimeSec, elevationGain);

        rankings[owner] = ranking;
    });
    return rankings;
}

// ------------------------------------------------------------
//  Liga de grupo: temporadas, desafíos, títulos y actividad
// ------------------------------------------------------------
const CHALLENGE_METRICS = {
    distance: { label: "km", maxTarget: 20000 },
    elevation: { label: "m de desnivel", maxTarget: 20000 },
    activities: { label: "salidas", maxTarget: 20000 },
    time: { label: "horas en movimiento", maxTarget: 20000 }
};
const CHALLENGE_MIN_TARGET = 10;
const CHALLENGE_MAX_DAYS = 120;
const CHALLENGE_MAX_ACTIVE = 20;

function getSeasonInfoByNumber(seasonNumber, nowMs = Date.now()) {
    const number = Math.max(1, Math.floor(Number(seasonNumber) || 1));
    const startMs = LEAGUE_EPOCH_MS + (number - 1) * SEASON_DURATION_MS;
    const info = getSeasonInfo(Math.min(Math.max(nowMs, startMs), startMs + SEASON_DURATION_MS - 1));
    info.finished = nowMs > info.endMs;
    return info;
}

function entryMetricValue(entry, metric) {
    if (metric === "distance") return getEntryValue(entry, "distanceKm", true);
    if (metric === "elevation") return getEntryValue(entry, "elevationGain", true);
    if (metric === "activities") return 1;
    if (metric === "time") return getEntryValue(entry, "movingTimeSec", true) / 3600;
    return 0;
}

function sortEntriesByTime(entries) {
    return (Array.isArray(entries) ? entries : [])
        .filter(entryIsRankable)
        .map(entry => ({ entry, time: entryTimeMs(entry) }))
        .filter(item => Number.isFinite(item.time))
        .sort((a, b) => a.time - b.time);
}

function validateChallengeInput(input, nowMs = Date.now()) {
    const name = String(input && input.name || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (name.length < 3) throw clientError("El desafío necesita un nombre de al menos 3 caracteres.");
    const metric = String(input && input.metric || "");
    const definition = CHALLENGE_METRICS[metric];
    if (!definition) throw clientError("Elige un tipo de desafío válido.");
    const target = Number(input && input.target);
    if (!Number.isFinite(target) || target < CHALLENGE_MIN_TARGET || target > definition.maxTarget) {
        throw clientError("La meta del desafío debe estar entre 10 y 20000.");
    }
    const dayMs = 24 * 60 * 60 * 1000;
    const startsAtMs = input && input.startsAt ? Date.parse(String(input.startsAt)) : nowMs;
    const endsAtRaw = input && input.endsAt ? Date.parse(String(input.endsAt)) : NaN;
    if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtRaw)) throw clientError("Las fechas del desafío no son válidas.");
    // La fecha de fin es inclusiva: termina al final de ese día (UTC).
    const endsAtMs = /^\d{4}-\d{2}-\d{2}$/.test(String(input.endsAt)) ? endsAtRaw + dayMs - 1 : endsAtRaw;
    if (endsAtMs <= startsAtMs) throw clientError("La fecha de fin debe ser posterior al inicio.");
    if (endsAtMs < nowMs) throw clientError("La fecha de fin ya ha pasado.");
    if (startsAtMs < nowMs - 31 * dayMs) throw clientError("El inicio no puede ser anterior a hace 31 días.");
    if (endsAtMs - startsAtMs > CHALLENGE_MAX_DAYS * dayMs) throw clientError(`Un desafío puede durar como máximo ${CHALLENGE_MAX_DAYS} días.`);
    const roundedTarget = metric === "activities" ? Math.ceil(target) : Math.round(target * 10) / 10;
    return { name, metric, target: roundedTarget, startsAtMs, endsAtMs };
}

function challengeProgress(challenge, entries, members) {
    const progressByUser = {};
    (Array.isArray(members) ? members : []).forEach(member => {
        progressByUser[member.userId] = { userId: member.userId, nickname: member.nickname, value: 0, completedAtMs: null };
    });
    sortEntriesByTime(entries).forEach(({ entry, time }) => {
        if (time < challenge.startsAtMs || time > challenge.endsAtMs) return;
        const owner = getEntryValue(entry, "owner", false);
        const progress = progressByUser[owner];
        if (!progress) return;
        progress.value += entryMetricValue(entry, challenge.metric);
        if (progress.completedAtMs === null && progress.value >= challenge.target) progress.completedAtMs = time;
    });
    return Object.values(progressByUser)
        .map(item => ({
            userId: item.userId,
            nickname: item.nickname,
            value: Math.round(item.value * 10) / 10,
            percent: Math.min(100, Math.round(item.value / challenge.target * 100)),
            completed: item.completedAtMs !== null,
            completedAtMs: item.completedAtMs
        }))
        .sort((a, b) => (b.value - a.value) || String(a.nickname).localeCompare(String(b.nickname)));
}

function challengeStatus(challenge, nowMs = Date.now()) {
    if (nowMs < challenge.startsAtMs) return "upcoming";
    if (nowMs > challenge.endsAtMs) return "finished";
    return "active";
}

function challengeMedals(challenges, entries, members, nowMs = Date.now()) {
    return (Array.isArray(challenges) ? challenges : [])
        .filter(challenge => challengeStatus(challenge, nowMs) === "finished")
        .map(challenge => ({
            id: challenge.id,
            name: challenge.name,
            metric: challenge.metric,
            target: challenge.target,
            endsAtMs: challenge.endsAtMs,
            recipients: challengeProgress(challenge, entries, members)
                .filter(item => item.completed)
                .map(item => ({
                    userId: item.userId,
                    nickname: item.nickname,
                    completedAtMs: item.completedAtMs
                }))
                .sort((a, b) => (a.completedAtMs - b.completedAtMs) || a.nickname.localeCompare(b.nickname))
        }))
        .filter(challenge => challenge.recipients.length > 0)
        .sort((a, b) => b.endsAtMs - a.endsAtMs);
}

// Títulos de temporada calculados a partir de las marcas compartidas.
const SEASON_TITLES = [
    { key: "champion", icon: "\u{1F3C6}", name: "Campeón de temporada", description: "Más puntos de liga" },
    { key: "kingOfTheMountain", icon: "\u{1F451}", name: "King of the Mountain", description: "Más desnivel acumulado" },
    { key: "fastestRider", icon: "\u26A1", name: "Fastest Rider", description: "Velocidad punta más alta" },
    { key: "climbingBeast", icon: "\u26F0\uFE0F", name: "Climbing Beast", description: "Mayor desnivel en una salida" },
    { key: "mostConsistent", icon: "\u{1F525}", name: "Most Consistent", description: "Más salidas compartidas" }
];

function seasonTitles(entries, season, nicknames = {}) {
    const summary = groupRankingSummaryFromEntries(entries, { season });
    const riders = Object.keys(summary).map(userId => ({ userId, nickname: nicknames[userId] || "Ciclista", ...summary[userId] }));
    const pick = (score, tieBreak, format) => {
        const ranked = riders
            .map(rider => ({ rider, score: score(rider), tie: tieBreak(rider) }))
            .filter(item => Number.isFinite(item.score) && item.score > 0)
            .sort((a, b) => (b.score - a.score) || (b.tie - a.tie) || String(a.rider.nickname).localeCompare(String(b.rider.nickname)));
        if (!ranked.length) return null;
        const winner = ranked[0];
        return { userId: winner.rider.userId, nickname: winner.rider.nickname, value: format(winner.score) };
    };
    const scorers = {
        champion: () => pick(r => r.leaguePoints, r => r.totalDistanceKm, v => `${Math.round(v)} pts`),
        kingOfTheMountain: () => pick(r => r.totalElevationM, r => r.leaguePoints, v => `+${Math.round(v)} m`),
        fastestRider: () => pick(r => r.maxSpeedKmh, r => r.leaguePoints, v => `${v.toFixed(1)} km/h`),
        climbingBeast: () => pick(r => r.maxElevationGainM, r => r.totalElevationM, v => `+${Math.round(v)} m`),
        mostConsistent: () => pick(r => r.activityCount, r => r.totalDistanceKm, v => `${v} ${v === 1 ? "salida" : "salidas"}`)
    };
    return SEASON_TITLES.map(title => ({ ...title, winner: scorers[title.key]() }));
}

function groupActivityFeed(entries, challenges, nicknames = {}, options = {}) {
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 40));
    const sinceMs = Number(options.sinceMs) || 0;
    const items = [];
    const best = { distance: 0, elevation: 0, speed: 0 };
    sortEntriesByTime(entries).forEach(({ entry, time }) => {
        const owner = getEntryValue(entry, "owner", false);
        const distanceKm = getEntryValue(entry, "distanceKm", true);
        const elevationGain = getEntryValue(entry, "elevationGain", true);
        const maxSpeedKmh = getEntryValue(entry, "maxSpeedKmh", true);
        const movingTimeSec = getEntryValue(entry, "movingTimeSec", true);
        const records = [];
        if (distanceKm > best.distance && best.distance > 0) records.push("distance");
        if (elevationGain > best.elevation && best.elevation > 0) records.push("elevation");
        if (maxSpeedKmh > best.speed && best.speed > 0) records.push("speed");
        best.distance = Math.max(best.distance, distanceKm);
        best.elevation = Math.max(best.elevation, elevationGain);
        best.speed = Math.max(best.speed, maxSpeedKmh);
        if (time < sinceMs) return;
        items.push({
            type: "activity",
            timeMs: time,
            userId: owner,
            nickname: nicknames[owner] || "Ciclista",
            distanceKm: Math.round(distanceKm * 10) / 10,
            elevationGain: Math.round(elevationGain),
            movingTimeSec: Math.round(movingTimeSec),
            maxSpeedKmh: Math.round(maxSpeedKmh * 10) / 10,
            points: calculateActivityPoints(distanceKm, movingTimeSec, elevationGain),
            groupRecords: records
        });
    });
    (Array.isArray(challenges) ? challenges : []).forEach(challenge => {
        if (challenge.createdAtMs && challenge.createdAtMs >= sinceMs) {
            items.push({ type: "challenge-created", timeMs: challenge.createdAtMs, userId: challenge.createdBy, nickname: nicknames[challenge.createdBy] || "Ciclista", challengeId: challenge.id, challengeName: challenge.name });
        }
        (challenge.progress || []).forEach(progress => {
            if (progress.completed && progress.completedAtMs >= sinceMs) {
                items.push({ type: "challenge-completed", timeMs: progress.completedAtMs, userId: progress.userId, nickname: progress.nickname, challengeId: challenge.id, challengeName: challenge.name });
            }
        });
    });
    return items.sort((a, b) => b.timeMs - a.timeMs).slice(0, limit);
}

function recordTimeMs(record, field) {
    const raw = String(getEntryValue(record, field, false) || "").replace(" ", "T");
    const time = Date.parse(raw);
    return Number.isFinite(time) ? time : NaN;
}

// Contexto del grupo activo del usuario autenticado. Lanza un error con .status si no es válido.
function loadActiveGroupContext(authId, app = $app) {
    const fail = (status, message) => { throw clientError(message, status); };
    const user = app.findRecordById("users", authId);
    const groupId = user.getString("groupCode");
    if (!groupId) fail(404, "No hay un grupo activo.");
    const safeGroupId = requireSafeValue(groupId, "groupId");
    if (!safeMembership(safeGroupId, user.id, app).length) fail(403, "Ya no tienes autorización para consultar este grupo.");
    const group = app.findRecordById("mtb_groups", safeGroupId);
    const memberships = findAllRecordsByFilter("mtb_group_members", "group = {:group}", "", app, { group: safeGroupId });
    const profiles = new Map(findRecordsByIds(app, "users", memberships.map(membership => membership.getString("user")))
        .map(profile => [profile.id, profile]));
    const nicknames = {};
    const members = memberships.map((membership) => {
        const userId = membership.getString("user");
        let nickname = membership.getString("nickname") || "";
        const profile = profiles.get(userId);
        if (profile) nickname = profile.getString("nickname").trim() || nickname;
        nicknames[userId] = nickname || "Apodo pendiente";
        return { userId, nickname: nicknames[userId] };
    });
    return { user, groupId: safeGroupId, group, members, nicknames, isAdmin: group.getString("owner") === user.id };
}

function challengeFromRecord(record) {
    return {
        id: record.id,
        name: record.getString("name"),
        metric: record.getString("metric"),
        target: record.getFloat("target"),
        startsAtMs: recordTimeMs(record, "startsAt"),
        endsAtMs: recordTimeMs(record, "endsAt"),
        createdBy: record.getString("createdBy"),
        createdAtMs: recordTimeMs(record, "created")
    };
}

// Para cada segmento, el miembro con el mejor tiempo del grupo suma un liderato.
function segmentLeadsByUser(efforts) {
    const bestBySegment = {};
    (Array.isArray(efforts) ? efforts : []).forEach(effort => {
        const segment = getEntryValue(effort, "segment", false);
        const owner = getEntryValue(effort, "owner", false);
        const seconds = getEntryValue(effort, "elapsedSeconds", true);
        if (!segment || !owner || !(seconds > 0)) return;
        const current = bestBySegment[segment];
        if (!current || seconds < current.seconds) bestBySegment[segment] = { owner, seconds };
    });
    const leads = {};
    Object.values(bestBySegment).forEach(best => { leads[best.owner] = (leads[best.owner] || 0) + 1; });
    return leads;
}

module.exports = {
    SAFE_ID_RE,
    SAFE_INVITE_RE,
    SEASON_DURATION_DAYS,
    SEASON_DURATION_MS,
    LEAGUE_EPOCH_MS,
    requireSafeValue,
    requireNickname,
    requireVerifiedCommunityUser,
    clientError,
    bindGroupBody,
    groupsHandleError,
    safeMembership,
    findRecordsByIds,
    findAllRecordsByFilter,
    deleteAllRecordsByFilter,
    getSeasonInfo,
    calculateActivityPoints,
    entryIsRankable,
    recordGroupDuelAttempt,
    firstTrackTimestampMs,
    calculateGroupActivityMetrics,
    groupRankingSummaryFromEntries,
    entryTimeMs,
    CHALLENGE_METRICS,
    CHALLENGE_MAX_ACTIVE,
    getSeasonInfoByNumber,
    validateChallengeInput,
    challengeProgress,
    challengeStatus,
    challengeMedals,
    SEASON_TITLES,
    seasonTitles,
    groupActivityFeed,
    segmentLeadsByUser,
    recordTimeMs,
    loadActiveGroupContext,
    challengeFromRecord
};
