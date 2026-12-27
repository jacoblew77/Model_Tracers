/**
 * Scheduled Multi-Model (NOAA GFS -4d..+16d & ECMWF IFS -4d..+15d) 8-Level Static Binary Builder
 * Zero npm dependencies (Node 20/24+).
 * - Sized at 15x21 (315 nodes, 7 batches) so combined GFS + ECMWF stays under Open-Meteo's 5,000 calls/hr limit.
 * - Fails fast on hourly 429 limits (Retry-After > 75s) and salvages live Pages cache in <2s.
 * - Incrementally reuses up-to-date model caches per model & per file from deployed GitHub Pages.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';

const SITE_DIR = path.resolve('./_site');
const ROOT_DATA_DIR = path.join(SITE_DIR, 'data');

const RD = 287.05;
const GRAV = 9.80665;

const BASIN = {
  minLat: -10,
  maxLat: 65,
  minLon: -165,
  maxLon: -45,
  nLat: 15, // ~5.36° lat spacing (bicubic upsampled 4x in client)
  nLon: 21, // 6.00° lon spacing (315 nodes = 7 batches of 45)
  label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
};

const LEVELS = ['10m', '925hPa', '850hPa', '700hPa', '600hPa', '500hPa', '400hPa', '250hPa'];
const LEVEL_PRESSURE_HPA = {
  '10m': 1000,
  '925hPa': 925,
  '850hPa': 850,
  '700hPa': 700,
  '600hPa': 600,
  '500hPa': 500,
  '400hPa': 400,
  '250hPa': 250
};

const STATIC_WEB_FILES = ['index.html', 'styles.css', 'engine.js', 'app.js'];

const MODELS = [
  {
    id: 'gfs',
    name: 'NOAA GFS',
    endpoint: 'https://api.open-meteo.com/v1/gfs',
    metaUrls: [
      'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
      'https://openmeteo.s3.amazonaws.com/data/ncep_gfs025/static/meta.json'
    ],
    lagSec: 4 * 3600 + 20 * 60,
    cycleIntervalHrs: 6,
    pastDays: 4,
    forecastDays: 16, // Full GFS 384-hour forecast domain
    mirrorRootData: true
  },
  {
    id: 'ecmwf',
    name: 'ECMWF IFS',
    endpoint: 'https://api.open-meteo.com/v1/ecmwf',
    metaUrls: [
      'https://api.open-meteo.com/data/ecmwf_ifs025/static/meta.json',
      'https://openmeteo.s3.amazonaws.com/data/ecmwf_ifs025/static/meta.json'
    ],
    lagSec: 7 * 3600 + 30 * 60,
    cycleIntervalHrs: 6,
    pastDays: 4,
    forecastDays: 15, // Full ECMWF IFS 360-hour forecast domain
    mirrorRootData: false
  }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGetRaw(urlStr, timeoutMs = 45000, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const client = urlObj.protocol === 'http:' ? http : https;
    const req = client.get(
      urlObj,
      {
        agent: false,
        headers: {
          'User-Agent': 'Model-Tracers-MultiModel-Builder/3.2',
          'Accept-Encoding': 'gzip, deflate',
          'Connection': 'close'
        }
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many HTTP redirects'));
            return;
          }
          const nextUrl = new URL(res.headers.location, urlObj).toString();
          resolve(httpGetRaw(nextUrl, timeoutMs, redirectsLeft - 1));
          return;
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', (err) => reject(err));
        res.on('end', () => {
          try {
            let buffer = Buffer.concat(chunks);
            const enc = (res.headers['content-encoding'] || '').toLowerCase();
            if (enc === 'gzip' && buffer.length > 0) {
              buffer = zlib.gunzipSync(buffer);
            } else if (enc === 'deflate' && buffer.length > 0) {
              buffer = zlib.inflateSync(buffer);
            }
            resolve({
              ok: status >= 200 && status < 300,
              status,
              headers: res.headers,
              buffer
            });
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));
  });
}

function formatCycleTag(unixSec, stepHrs = 6) {
  const d = new Date(unixSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(Math.floor(d.getUTCHours() / stepHrs) * stepHrs).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}Z`;
}

async function resolveLatestCycleTag(modelCfg) {
  for (const url of modelCfg.metaUrls) {
    try {
      const res = await httpGetRaw(url, 6000);
      if (res.ok) {
        const meta = JSON.parse(res.buffer.toString('utf8'));
        if (typeof meta.last_run_initialisation_time === 'number' && meta.last_run_initialisation_time > 1700000000) {
          return formatCycleTag(meta.last_run_initialisation_time, modelCfg.cycleIntervalHrs);
        }
      }
    } catch (_) { /* try next */ }
  }
  return formatCycleTag(Math.floor(Date.now() / 1000) - modelCfg.lagSec, modelCfg.cycleIntervalHrs);
}

async function copyStaticAppFiles() {
  await fs.mkdir(ROOT_DATA_DIR, { recursive: true });
  for (const file of STATIC_WEB_FILES) {
    await fs.copyFile(path.resolve(file), path.join(SITE_DIR, file));
  }
  await fs.writeFile(path.join(SITE_DIR, '.nojekyll'), '');
}

async function stageReusableModelCache(baseUrl, modelCfg, modelDir, targetCycleTag, allowStaleFallback = false) {
  const emptyState = {
    matchedCycleTag: null,
    reusedSurface: false,
    reusedLevelFiles: {},
    hasPwat: true,
    hasCape: true,
    hasModelOmega: false,
    numT: null
  };
  if (!baseUrl) return emptyState;
  const cleanBase = baseUrl.replace(/\/+$/, '');

  const candidatePaths = [`${cleanBase}/data/${modelCfg.id}`];
  if (modelCfg.id === 'gfs') candidatePaths.push(`${cleanBase}/data`);

  for (const remoteDir of candidatePaths) {
    try {
      const manRes = await httpGetRaw(`${remoteDir}/manifest.json?t=${Date.now()}`, 8000);
      if (!manRes.ok) continue;
      const manifest = JSON.parse(manRes.buffer.toString('utf8'));

      if (manifest.format !== 'MTR2') continue;
      if (!allowStaleFallback && (manifest.nLat !== BASIN.nLat || manifest.nLon !== BASIN.nLon)) continue;
      if (manifest.modelId && manifest.modelId !== modelCfg.id) continue;

      if (!allowStaleFallback && manifest.cycleTag !== targetCycleTag) {
        console.log(`[${modelCfg.id.toUpperCase()}] Live Pages cache is ${manifest.cycleTag}; newer run ${targetCycleTag} available.`);
        return emptyState;
      }

      if (!allowStaleFallback &&
          (manifest.forecastDays !== modelCfg.forecastDays || manifest.pastDays !== modelCfg.pastDays)) {
        console.log(
          `[${modelCfg.id.toUpperCase()}] Live Pages horizon (${manifest.pastDays || 7}d/${manifest.forecastDays || 7}d) ` +
          `differs from target (${modelCfg.pastDays}d/${modelCfg.forecastDays}d); rebuilding.`
        );
        return emptyState;
      }

      const canReuseLevels = Boolean(manifest.hasModelOmega) || allowStaleFallback;

      let reusedSurface = false;
      if (manifest.surfaceFile) {
        const sRes = await httpGetRaw(`${remoteDir}/${manifest.surfaceFile}?t=${Date.now()}`, 25000);
        if (sRes.ok && sRes.buffer.byteLength >= 1024) {
          await fs.writeFile(path.join(modelDir, 'surface.bin'), sRes.buffer);
          reusedSurface = true;
        }
      }

      const reusedLevelFiles = {};
      if (canReuseLevels) {
        const srcLevels = manifest.levelFiles || {};
        for (const lvl of LEVELS) {
          const fname = srcLevels[lvl];
          if (!fname) continue;
          const fRes = await httpGetRaw(`${remoteDir}/${fname}?t=${Date.now()}`, 25000);
          if (fRes.ok && fRes.buffer.byteLength >= 1024) {
            const outName = `level-${lvl}.bin`;
            await fs.writeFile(path.join(modelDir, outName), fRes.buffer);
            reusedLevelFiles[lvl] = outName;
          }
        }
      }

      return {
        matchedCycleTag: manifest.cycleTag,
        reusedSurface,
        reusedLevelFiles,
        hasPwat: manifest.hasPwat !== false,
        hasCape: manifest.hasCape !== false,
        hasModelOmega: Boolean(manifest.hasModelOmega),
        numT: manifest.numT || null
      };
    } catch (_) { /* try next */ }
  }
  return emptyState;
}

async function fetchBatchWithCiRetry(url, modelId, batchIdx, totalBatches) {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await httpGetRaw(url, 45000);
      if (res.status === 429) {
        const retryHdr = parseFloat(res.headers['retry-after']);
        // If Open-Meteo demands >75s wait (hourly/daily quota exhausted) or we're on final attempt, fail fast to salvage cache
        if ((!Number.isNaN(retryHdr) && retryHdr > 75) || attempt === maxAttempts - 1) {
          throw new Error(`Open-Meteo HTTP 429 rate limit (Retry-After=${retryHdr || 'unset'}s); failing fast to salvage cache.`);
        }
        const waitMs = (!Number.isNaN(retryHdr) && retryHdr > 0)
          ? (retryHdr * 1000 + 2000)
          : 62000;
        console.log(`[${modelId.toUpperCase()}] Batch ${batchIdx + 1}/${totalBatches} hit 429; waiting ${(waitMs / 1000).toFixed(0)}s...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const txt = res.buffer.toString('utf8').slice(0, 160);
        const err = new Error(`HTTP ${res.status}: ${txt}`);
        err.status = res.status;
        throw err;
      }
      return JSON.parse(res.buffer.toString('utf8'));
    } catch (err) {
      if (err.status === 400 || String(err.message).includes('429 rate limit') || attempt === maxAttempts - 1) {
        throw err;
      }
      console.log(`[${modelId.toUpperCase()}] Batch ${batchIdx + 1} error (${err.message}), retry ${attempt + 1}/${maxAttempts - 1}...`);
      await sleep(4000 * (attempt + 1));
    }
  }
  throw new Error(`Batch ${batchIdx + 1}/${totalBatches} failed after ${maxAttempts} attempts`);
}

function safeVal(arr, t, fallback) {
  if (!arr) return fallback;
  const v = arr[t];
  if (v !== null && v !== undefined && !Number.isNaN(v)) return v;
  for (let d = 1; d <= 6; d++) {
    if (t - d >= 0 && arr[t - d] !== null && arr[t - d] !== undefined && !Number.isNaN(arr[t - d])) {
      return arr[t - d];
    }
    if (t + d < arr.length && arr[t + d] !== null && arr[t + d] !== undefined && !Number.isNaN(arr[t + d])) {
      return arr[t + d];
    }
  }
  return fallback;
}

function findValidTimeCount(sampleHourly, rawLen) {
  const probeKeys = ['wind_speed_500hPa', 'wind_speed_700hPa', 'wind_speed_10m', 'pressure_msl'];
  let refArr = null;
  for (const k of probeKeys) {
    if (Array.isArray(sampleHourly[k])) {
      refArr = sampleHourly[k];
      break;
    }
  }
  if (!refArr) return rawLen;
  let lastValid = rawLen - 1;
  while (lastValid > 24 && (refArr[lastValid] === null || refArr[lastValid] === undefined || Number.isNaN(refArr[lastValid]))) {
    lastValid--;
  }
  return lastValid + 1;
}

function convertApiVerticalVelocityToOmegaPaS(rawVal, unitStr, pHpa, tempC) {
  if (rawVal === null || rawVal === undefined || Number.isNaN(rawVal)) return 0;
  const u = String(unitStr || 'm/s').toLowerCase();
  if (u.includes('hpa/s')) return rawVal * 100.0;
  if (u.includes('pa/s')) return rawVal;

  let wMetersSec = rawVal;
  if (u.includes('km/h')) wMetersSec = rawVal / 3.6;
  else if (u.includes('mph')) wMetersSec = rawVal * 0.44704;
  else if (u.includes('kn') || u.includes('kt')) wMetersSec = rawVal * 0.514444;

  const pPa = pHpa * 100.0;
  const tK = Math.max(180, tempC + 273.15);
  const omega = -((pPa * GRAV) / (RD * tK)) * wMetersSec;
  return Math.max(-25, Math.min(25, omega));
}

function specificHumidityFromTd(tdC, pHpa) {
  const e = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
  return (0.622 * e) / Math.max(10, pHpa - 0.378 * e);
}

function packMtr2Binary(headerMeta, fieldDefs, floatArrays) {
  const hdrObj = {
    ...headerMeta,
    fields: fieldDefs.map(({ key, scale, offset }) => ({ key, scale, offset }))
  };
  const hdrBytes = Buffer.from(JSON.stringify(hdrObj), 'utf8');
  const hdrLen = hdrBytes.byteLength;
  const payloadOffset = Math.ceil((8 + hdrLen) / 4) * 4;
  const totalSamples = floatArrays[0].length;
  const totalBytes = payloadOffset + fieldDefs.length * totalSamples * 2;

  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);
  dv.setUint8(0, 0x4d);
  dv.setUint8(1, 0x54);
  dv.setUint8(2, 0x52);
  dv.setUint8(3, 0x32);
  dv.setUint32(4, hdrLen, true);
  new Uint8Array(buf, 8, hdrLen).set(hdrBytes);

  let byteCursor = payloadOffset;
  for (let f = 0; f < fieldDefs.length; f++) {
    const { scale, offset } = fieldDefs[f];
    const src = floatArrays[f];
    for (let i = 0; i < totalSamples; i++) {
      const raw = Math.round((src[i] - offset) * scale);
      const clamped = raw < -32768 ? -32768 : (raw > 32767 ? 32767 : raw);
      dv.setInt16(byteCursor, clamped, true);
      byteCursor += 2;
    }
  }
  return Buffer.from(buf);
}

function buildOrderedLevelMap(mapObj) {
  const ordered = {};
  for (const lvl of LEVELS) {
    if (mapObj[lvl]) ordered[lvl] = mapObj[lvl];
  }
  return ordered;
}

async function writeModelManifestAndMirror(modelCfg, modelDir, cycleTag, numT, hasPwat, hasCape, hasModelOmega, levelFilesMap) {
  const orderedLevels = buildOrderedLevelMap(levelFilesMap);
  const manifest = {
    format: 'MTR2',
    modelId: modelCfg.id,
    modelName: modelCfg.name,
    cycleTag,
    generatedAt: Date.now(),
    nLat: BASIN.nLat,
    nLon: BASIN.nLon,
    numT,
    pastDays: modelCfg.pastDays,
    forecastDays: modelCfg.forecastDays,
    hasPwat,
    hasCape,
    hasModelOmega,
    levels: Object.keys(orderedLevels),
    surfaceFile: 'surface.bin',
    levelFiles: orderedLevels
  };
  const manJson = JSON.stringify(manifest, null, 2);
  await fs.writeFile(path.join(modelDir, 'manifest.json'), manJson);

  if (modelCfg.mirrorRootData) {
    await fs.writeFile(path.join(ROOT_DATA_DIR, 'manifest.json'), manJson);
    await fs.copyFile(path.join(modelDir, 'surface.bin'), path.join(ROOT_DATA_DIR, 'surface.bin'));
    for (const fname of Object.values(orderedLevels)) {
      await fs.copyFile(path.join(modelDir, fname), path.join(ROOT_DATA_DIR, fname));
    }
  }
  return manifest;
}

async function filterSupportedVariables(modelCfg, candidateVars) {
  const testUrl =
    `${modelCfg.endpoint}?latitude=35.2&longitude=-111.6` +
    `&hourly=${candidateVars.join(',')}&wind_speed_unit=ms&timeformat=unixtime&forecast_days=1&timezone=GMT`;
  const probe = await httpGetRaw(testUrl, 12000);
  if (probe.ok) return candidateVars;

  console.log(`[${modelCfg.id.toUpperCase()}] Probe returned HTTP ${probe.status}; filtering optional variables...`);
  const optionalPatterns = [
    /^total_column_integrated_water_vapour$/,
    /^cape$/,
    /^vertical_velocity_/
  ];
  let filtered = [...candidateVars];
  for (const pat of optionalPatterns) {
    const nextTry = filtered.filter((v) => !pat.test(v));
    if (nextTry.length === filtered.length) continue;
    const retryRes = await httpGetRaw(
      `${modelCfg.endpoint}?latitude=35.2&longitude=-111.6` +
      `&hourly=${nextTry.join(',')}&wind_speed_unit=ms&timeformat=unixtime&forecast_days=1&timezone=GMT`,
      12000
    );
    filtered = nextTry;
    if (retryRes.ok) return filtered;
  }
  return filtered;
}

async function buildModelSnapshots(modelCfg, modelDir, cycleTag, cacheState) {
  const needSurface = !cacheState.reusedSurface;
  const missingLevels = LEVELS.filter((lvl) => !cacheState.reusedLevelFiles[lvl]);

  if (!needSurface && missingLevels.length === 0) {
    const fallbackNumT = (modelCfg.pastDays + modelCfg.forecastDays) * 24;
    const man = await writeModelManifestAndMirror(
      modelCfg, modelDir, cycleTag, cacheState.numT || fallbackNumT,
      cacheState.hasPwat, cacheState.hasCape, cacheState.hasModelOmega, cacheState.reusedLevelFiles
    );
    console.log(`[${modelCfg.id.toUpperCase()}] All ${LEVELS.length} levels + surface.bin reused from Pages cache (${cycleTag}) in <2s.`);
    return man;
  }

  const dLat = (BASIN.maxLat - BASIN.minLat) / (BASIN.nLat - 1);
  const dLon = (BASIN.maxLon - BASIN.minLon) / (BASIN.nLon - 1);

  const reqLats = [];
  const reqLons = [];
  for (let r = 0; r < BASIN.nLat; r++) {
    const lat = (BASIN.minLat + r * dLat).toFixed(2);
    for (let c = 0; c < BASIN.nLon; c++) {
      reqLats.push(lat);
      reqLons.push((BASIN.minLon + c * dLon).toFixed(2));
    }
  }

  const varSet = new Set();
  if (needSurface) {
    varSet.add('pressure_msl');
    varSet.add('precipitation');
    varSet.add('total_column_integrated_water_vapour');
    varSet.add('cape');
  }
  for (const lvl of missingLevels) {
    if (lvl === '10m') {
      varSet.add('wind_speed_10m');
      varSet.add('wind_direction_10m');
      varSet.add('temperature_2m');
      varSet.add('relative_humidity_2m');
      varSet.add('dew_point_2m');
      varSet.add('geopotential_height_500hPa');
    } else {
      varSet.add(`wind_speed_${lvl}`);
      varSet.add(`wind_direction_${lvl}`);
      varSet.add(`geopotential_height_${lvl}`);
      varSet.add(`temperature_${lvl}`);
      varSet.add(`relative_humidity_${lvl}`);
      varSet.add(`vertical_velocity_${lvl}`);
    }
  }

  const varList = await filterSupportedVariables(modelCfg, Array.from(varSet));
  const BATCH_SIZE = 45; // 7 batches for 315 nodes
  const totalDays = modelCfg.pastDays + modelCfg.forecastDays;
  const weightPerBatch = BATCH_SIZE * Math.max(1, varList.length / 10) * Math.max(1, totalDays / 14);
  const staggerMs = Math.max(8500, Math.ceil((weightPerBatch / 450) * 60000));

  const urls = [];
  for (let k = 0; k < reqLats.length; k += BATCH_SIZE) {
    const bLat = reqLats.slice(k, k + BATCH_SIZE).join(',');
    const bLon = reqLons.slice(k, k + BATCH_SIZE).join(',');
    urls.push(
      `${modelCfg.endpoint}?latitude=${bLat}&longitude=${bLon}` +
      `&hourly=${varList.join(',')}&wind_speed_unit=ms&timeformat=unixtime` +
      `&past_days=${modelCfg.pastDays}&forecast_days=${modelCfg.forecastDays}&timezone=GMT`
    );
  }

  const reusedCount = LEVELS.length - missingLevels.length;
  console.log(
    `[${modelCfg.id.toUpperCase()}] Run ${cycleTag} (-${modelCfg.pastDays}d..+${modelCfg.forecastDays}d): ` +
    `Reusing ${reusedCount} level(s), surface=${cacheState.reusedSurface}; ` +
    `fetching [${missingLevels.join(', ')}] (${varList.length} vars, ${urls.length} batches, ${(staggerMs / 1000).toFixed(1)}s pacing)...`
  );

  const flatResults = [];
  for (let b = 0; b < urls.length; b++) {
    if (b > 0) await sleep(staggerMs);
    const res = await fetchBatchWithCiRetry(urls[b], modelCfg.id, b, urls.length);
    if (Array.isArray(res)) flatResults.push(...res);
    else if (res) flatResults.push(res);
    console.log(`  [${modelCfg.id.toUpperCase()}] Loaded batch ${b + 1}/${urls.length} (${flatResults.length}/${reqLats.length} nodes)`);
  }

  if (flatResults.length !== BASIN.nLat * BASIN.nLon) {
    throw new Error(`Node count mismatch: expected ${BASIN.nLat * BASIN.nLon}, got ${flatResults.length}`);
  }

  const sampleUnits = flatResults[0].hourly_units || {};
  const rawTimes = flatResults[0].hourly.time;
  const numT = findValidTimeCount(flatResults[0].hourly, rawTimes.length);
  const times = rawTimes.slice(0, numT);
  const numPts = flatResults.length;
  const totalLen = numPts * numT;
  const deg2rad = Math.PI / 180;

  let hasModelOmega = cacheState.hasModelOmega;
  if (varList.some((v) => v.startsWith('vertical_velocity_'))) {
    hasModelOmega = Boolean(flatResults[0].hourly.vertical_velocity_500hPa || flatResults[0].hourly.vertical_velocity_700hPa);
  }

  const commonHeader = {
    format: 'MTR2',
    modelId: modelCfg.id,
    modelName: modelCfg.name,
    cycleTag,
    generatedAt: Date.now(),
    domainLabel: BASIN.label,
    minLat: BASIN.minLat,
    maxLat: BASIN.maxLat,
    minLon: BASIN.minLon,
    maxLon: BASIN.maxLon,
    dLat,
    dLon,
    nLat: BASIN.nLat,
    nLon: BASIN.nLon,
    pastDays: modelCfg.pastDays,
    forecastDays: modelCfg.forecastDays,
    hasModelOmega,
    times
  };

  const finalLevelFiles = { ...cacheState.reusedLevelFiles };
  const inMemoryTdByLvl = {};
  const inMemoryTempByLvl = {};

  for (const level of missingLevels) {
    const isSfc = level === '10m';
    const ghLevel = isSfc ? '500hPa' : level;
    const pHpa = LEVEL_PRESSURE_HPA[level] || 700;
    const spdKey = `wind_speed_${level}`;
    const dirKey = `wind_direction_${level}`;
    const ghKey = `geopotential_height_${ghLevel}`;
    const tempKey = isSfc ? 'temperature_2m' : `temperature_${level}`;
    const rKey = isSfc ? 'relative_humidity_2m' : `relative_humidity_${level}`;
    const vvKey = isSfc ? null : `vertical_velocity_${level}`;
    const vvUnit = vvKey ? (sampleUnits[vvKey] || 'm/s') : 'm/s';

    const u = new Float32Array(totalLen);
    const v = new Float32Array(totalLen);
    const gh = new Float32Array(totalLen);
    const temp = new Float32Array(totalLen);
    const td = new Float32Array(totalLen);
    const rh = new Float32Array(totalLen);
    const omega = new Float32Array(totalLen);

    for (let idx = 0; idx < numPts; idx++) {
      const h = flatResults[idx].hourly;
      const base = idx * numT;
      let lastS = 0, lastD = 0, lastZ = (pHpa === 500 ? 5600 : 3000), lastT = 10, lastRh = 50, lastVv = 0;

      for (let t = 0; t < numT; t++) {
        const s = safeVal(h[spdKey], t, lastS); lastS = s;
        const d = safeVal(h[dirKey], t, lastD); lastD = d;
        const zM = safeVal(h[ghKey], t, lastZ); lastZ = zM;
        const tC = safeVal(h[tempKey], t, lastT); lastT = tC;
        const rhPct = Math.max(1, Math.min(100, safeVal(h[rKey], t, lastRh))); lastRh = rhPct;

        let tdC;
        if (isSfc && h.dew_point_2m && h.dew_point_2m[t] !== null && h.dew_point_2m[t] !== undefined) {
          tdC = h.dew_point_2m[t];
        } else {
          const gamma = (17.625 * tC) / (243.04 + tC) + Math.log(rhPct / 100);
          tdC = (243.04 * gamma) / (17.625 - gamma);
        }

        let wPaS = 0;
        if (vvKey && h[vvKey]) {
          const rawVv = safeVal(h[vvKey], t, lastVv);
          lastVv = rawVv;
          wPaS = convertApiVerticalVelocityToOmegaPaS(rawVv, vvUnit, pHpa, tC);
        }

        const rad = d * deg2rad;
        const pos = base + t;
        u[pos] = -s * Math.sin(rad);
        v[pos] = -s * Math.cos(rad);
        gh[pos] = zM * 0.1;
        temp[pos] = tC;
        td[pos] = tdC;
        rh[pos] = rhPct;
        omega[pos] = wPaS;
      }
    }

    inMemoryTdByLvl[level] = td;
    inMemoryTempByLvl[level] = temp;

    const fname = `level-${level}.bin`;
    const fieldDefs = [
      { key: 'u', scale: 100, offset: 0 },
      { key: 'v', scale: 100, offset: 0 },
      { key: 'gh', scale: 10, offset: 0 },
      { key: 'temp', scale: 100, offset: 0 },
      { key: 'td', scale: 100, offset: 0 },
      { key: 'rh', scale: 100, offset: 0 }
    ];
    const arraysToPack = [u, v, gh, temp, td, rh];

    if (!isSfc && hasModelOmega) {
      fieldDefs.push({ key: 'omega', scale: 1000, offset: 0 });
      arraysToPack.push(omega);
    }

    const lvlBuf = packMtr2Binary(
      { ...commonHeader, kind: 'level', level, ghLevel },
      fieldDefs,
      arraysToPack
    );
    await fs.writeFile(path.join(modelDir, fname), lvlBuf);
    finalLevelFiles[level] = fname;
    console.log(`  [${modelCfg.id.toUpperCase()}] Packed ${fname} (${(lvlBuf.byteLength / 1024).toFixed(0)} KB, ${numT}h, modelOmega=${!isSfc && hasModelOmega})`);
  }

  let hasPwat = cacheState.hasPwat;
  let hasCape = cacheState.hasCape;

  if (needSurface) {
    const mslp = new Float32Array(totalLen);
    const prcp = new Float32Array(totalLen);
    const pwat = new Float32Array(totalLen);
    const cape = new Float32Array(totalLen);

    const nativePwat = Boolean(flatResults[0].hourly.total_column_integrated_water_vapour);
    const nativeCape = Boolean(flatResults[0].hourly.cape);

    for (let idx = 0; idx < numPts; idx++) {
      const h = flatResults[idx].hourly;
      const base = idx * numT;
      let lastP = 1013.2, lastPw = 18, lastCape = 0;
      for (let t = 0; t < numT; t++) {
        lastP = safeVal(h.pressure_msl, t, lastP);
        mslp[base + t] = lastP;
        prcp[base + t] = Math.max(0, safeVal(h.precipitation, t, 0));

        if (nativePwat) {
          lastPw = Math.max(0, safeVal(h.total_column_integrated_water_vapour, t, lastPw));
          pwat[base + t] = lastPw;
        }
        if (nativeCape) {
          lastCape = Math.max(0, safeVal(h.cape, t, lastCape));
          cape[base + t] = lastCape;
        }
      }
    }

    if (!nativePwat && inMemoryTdByLvl['925hPa'] && inMemoryTdByLvl['700hPa'] && inMemoryTdByLvl['500hPa']) {
      const intLvls = ['10m', '925hPa', '850hPa', '700hPa', '600hPa', '500hPa', '400hPa', '250hPa']
        .filter((l) => Boolean(inMemoryTdByLvl[l]));
      for (let i = 0; i < totalLen; i++) {
        let colKgM2 = 0;
        for (let k = 0; k < intLvls.length - 1; k++) {
          const p0 = k === 0 ? Math.max(935, mslp[i]) : LEVEL_PRESSURE_HPA[intLvls[k]];
          const p1 = LEVEL_PRESSURE_HPA[intLvls[k + 1]];
          if (p0 <= p1) continue;
          const q0 = specificHumidityFromTd(inMemoryTdByLvl[intLvls[k]][i], p0);
          const q1 = specificHumidityFromTd(inMemoryTdByLvl[intLvls[k + 1]][i], p1);
          colKgM2 += (0.5 * (q0 + q1) * ((p0 - p1) * 100.0)) / GRAV;
        }
        pwat[i] = Math.max(0, Math.min(95, colKgM2));
      }
      hasPwat = true;
    } else {
      hasPwat = nativePwat;
    }

    if (!nativeCape && inMemoryTempByLvl['850hPa'] && inMemoryTempByLvl['500hPa'] && inMemoryTdByLvl['850hPa']) {
      const t850 = inMemoryTempByLvl['850hPa'], td850 = inMemoryTdByLvl['850hPa'], t500 = inMemoryTempByLvl['500hPa'];
      for (let i = 0; i < totalLen; i++) {
        const lapse = (t850[i] - t500[i]) - 23.0;
        const moist = Math.max(0, td850[i] - 4.0);
        cape[i] = (lapse > 0 && moist > 0) ? Math.min(3500, lapse * moist * 26) : 0;
      }
      hasCape = true;
    } else {
      hasCape = nativeCape;
    }

    const surfaceBuf = packMtr2Binary(
      { ...commonHeader, hasPwat, hasCape, kind: 'surface' },
      [
        { key: 'mslp', scale: 100, offset: 1000 },
        { key: 'prcp', scale: 100, offset: 0 },
        { key: 'pwat', scale: 100, offset: 0 },
        { key: 'cape', scale: 2, offset: 0 }
      ],
      [mslp, prcp, pwat, cape]
    );
    await fs.writeFile(path.join(modelDir, 'surface.bin'), surfaceBuf);
    console.log(`  [${modelCfg.id.toUpperCase()}] Packed surface.bin (${(surfaceBuf.byteLength / 1024).toFixed(0)} KB, ${numT}h, pwat=${hasPwat}, cape=${hasCape})`);
  }

  const man = await writeModelManifestAndMirror(
    modelCfg, modelDir, cycleTag, numT, hasPwat, hasCape, hasModelOmega, finalLevelFiles
  );
  console.log(`[${modelCfg.id.toUpperCase()}] 8-level extended snapshot ready for Run ${cycleTag} (${numT} hourly steps)!`);
  return man;
}

async function main() {
  await copyStaticAppFiles();

  const baseUrl = process.env.PAGES_BASE_URL || '';
  const forceRebuild = process.env.FORCE_REBUILD === 'true';
  const catalogModels = {};

  for (let mIdx = 0; mIdx < MODELS.length; mIdx++) {
    const modelCfg = MODELS[mIdx];
    const modelDir = path.join(ROOT_DATA_DIR, modelCfg.id);
    await fs.mkdir(modelDir, { recursive: true });

    const latestCycleTag = await resolveLatestCycleTag(modelCfg);
    console.log(`\n=== Target ${modelCfg.name} Cycle: ${latestCycleTag} (-${modelCfg.pastDays}d..+${modelCfg.forecastDays}d, forceRebuild=${forceRebuild}) ===`);

    const cacheState = forceRebuild
      ? { matchedCycleTag: null, reusedSurface: false, reusedLevelFiles: {}, hasPwat: true, hasCape: true, hasModelOmega: false, numT: null }
      : await stageReusableModelCache(baseUrl, modelCfg, modelDir, latestCycleTag, false);

    const needsDownload = !cacheState.reusedSurface || LEVELS.some((l) => !cacheState.reusedLevelFiles[l]);
    if (mIdx > 0 && needsDownload) {
      console.log('Pausing 12s between models...');
      await sleep(12000);
    }

    try {
      const man = await buildModelSnapshots(modelCfg, modelDir, latestCycleTag, cacheState);
      catalogModels[modelCfg.id] = {
        modelId: modelCfg.id,
        modelName: modelCfg.name,
        cycleTag: man.cycleTag,
        pastDays: man.pastDays,
        forecastDays: man.forecastDays,
        numT: man.numT,
        hasModelOmega: man.hasModelOmega,
        manifestPath: `./data/${modelCfg.id}/manifest.json`
      };
    } catch (err) {
      console.error(`[${modelCfg.id.toUpperCase()}] Fresh build error: ${err.message}`);
      const salvaged = await stageReusableModelCache(baseUrl, modelCfg, modelDir, latestCycleTag, true);
      if (salvaged.reusedSurface && Object.keys(salvaged.reusedLevelFiles).length > 0) {
        const man = await writeModelManifestAndMirror(
          modelCfg, modelDir, salvaged.matchedCycleTag || latestCycleTag, salvaged.numT || 336,
          salvaged.hasPwat, salvaged.hasCape, salvaged.hasModelOmega, salvaged.reusedLevelFiles
        );
        catalogModels[modelCfg.id] = {
          modelId: modelCfg.id,
          modelName: modelCfg.name,
          cycleTag: man.cycleTag,
          pastDays: man.pastDays,
          forecastDays: man.forecastDays,
          numT: man.numT,
          hasModelOmega: man.hasModelOmega,
          manifestPath: `./data/${modelCfg.id}/manifest.json`
        };
        console.log(`[${modelCfg.id.toUpperCase()}] Salvaged previous Pages snapshot (${man.cycleTag}).`);
      } else {
        console.warn(`[${modelCfg.id.toUpperCase()}] No static cache salvaged; client live fallback will handle on-demand requests.`);
      }
    }
  }

  await fs.writeFile(
    path.join(ROOT_DATA_DIR, 'models.json'),
    JSON.stringify({ updatedAt: Date.now(), models: catalogModels }, null, 2)
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
