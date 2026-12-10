/**
 * Scheduled GFS Moisture-Basin Static Binary Builder for GitHub Pages
 * Zero npm dependencies (Node 20/24+). Uses native node:https (agent: false) to avoid
 * Node 24 Undici parser assertions while preventing stale keep-alive socket drops.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';

const SITE_DIR = path.resolve('./_site');
const DATA_DIR = path.join(SITE_DIR, 'data');

const BASIN = {
  minLat: -10,
  maxLat: 65,
  minLon: -165,
  maxLon: -45,
  nLat: 21, // 3.75° lat spacing
  nLon: 29, // ~4.29° lon spacing (609 nodes)
  label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
};

const LEVELS = ['10m', '850hPa', '700hPa', '500hPa', '250hPa'];
const STATIC_WEB_FILES = ['index.html', 'styles.css', 'engine.js', 'app.js'];

const META_URLS = [
  'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
  'https://openmeteo.s3.amazonaws.com/data/ncep_gfs025/static/meta.json'
];
const GFS_ENDPOINT = 'https://api.open-meteo.com/v1/gfs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Native HTTPS/HTTP GET helper with fresh socket per request (agent: false),
 * automatic redirect handling, and gzip/deflate decompression (bypasses Node 24 Undici bug).
 */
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
          'User-Agent': 'Model-Tracers-GFS-Builder/1.0',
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

function formatCycleTag(unixSec) {
  const d = new Date(unixSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(Math.floor(d.getUTCHours() / 6) * 6).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}Z`;
}

function fallbackCycleTag() {
  const lagSec = 4 * 3600 + 15 * 60;
  return formatCycleTag(Math.floor(Date.now() / 1000) - lagSec);
}

async function resolveLatestCycleTag() {
  for (const url of META_URLS) {
    try {
      const res = await httpGetRaw(url, 6000);
      if (res.ok) {
        const meta = JSON.parse(res.buffer.toString('utf8'));
        if (typeof meta.last_run_initialisation_time === 'number') {
          return formatCycleTag(meta.last_run_initialisation_time);
        }
      }
    } catch (_) { /* try next */ }
  }
  return fallbackCycleTag();
}

async function copyStaticAppFiles() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  for (const file of STATIC_WEB_FILES) {
    await fs.copyFile(path.resolve(file), path.join(SITE_DIR, file));
  }
  await fs.writeFile(path.join(SITE_DIR, '.nojekyll'), '');
}

async function tryReuseDeployedData(baseUrl, targetCycleTag, allowStaleFallback = false) {
  if (!baseUrl) return false;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  try {
    const manRes = await httpGetRaw(`${cleanBase}/data/manifest.json?t=${Date.now()}`, 8000);
    if (!manRes.ok) return false;
    const manifest = JSON.parse(manRes.buffer.toString('utf8'));

    if (manifest.format !== 'MTR2' || manifest.nLat !== BASIN.nLat || manifest.nLon !== BASIN.nLon || !manifest.hasCape) {
      return false;
    }
    if (!allowStaleFallback && manifest.cycleTag !== targetCycleTag) {
      console.log(`Live Pages cache is ${manifest.cycleTag}; newer GFS run ${targetCycleTag} is available.`);
      return false;
    }

    const filesToCopy = [manifest.surfaceFile, ...Object.values(manifest.levelFiles || {})];
    for (const fname of filesToCopy) {
      const fRes = await httpGetRaw(`${cleanBase}/data/${fname}?t=${Date.now()}`, 20000);
      if (!fRes.ok || fRes.buffer.byteLength < 1024) return false;
      await fs.writeFile(path.join(DATA_DIR, fname), fRes.buffer);
    }

    await fs.writeFile(path.join(DATA_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`Reused deployed Pages snapshot (${manifest.cycleTag}) in <2s.`);
    return true;
  } catch (err) {
    console.log(`Could not reuse existing Pages data: ${err.message}`);
    return false;
  }
}

async function fetchBatchWithCiRetry(url, batchIdx, totalBatches) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await httpGetRaw(url, 45000);
      if (res.status === 429) {
        const retryHdr = parseFloat(res.headers['retry-after']);
        const waitMs = (!Number.isNaN(retryHdr) && retryHdr > 0)
          ? Math.min(120000, retryHdr * 1000 + 2000)
          : 65000;
        console.log(`Batch ${batchIdx + 1}/${totalBatches} hit 429; waiting ${(waitMs / 1000).toFixed(0)}s...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const txt = res.buffer.toString('utf8').slice(0, 140);
        throw new Error(`HTTP ${res.status}: ${txt}`);
      }
      return JSON.parse(res.buffer.toString('utf8'));
    } catch (err) {
      if (attempt === 4) throw err;
      console.log(`Batch ${batchIdx + 1} error (${err.message}), retry ${attempt + 1}/4...`);
      await sleep(5000 * (attempt + 1));
    }
  }
}

function safeVal(arr, t, fallback) {
  if (!arr) return fallback;
  const v = arr[t];
  if (v !== null && v !== undefined && !Number.isNaN(v)) return v;
  if (t > 0 && arr[t - 1] !== null && arr[t - 1] !== undefined) return arr[t - 1];
  return fallback;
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

async function buildFreshGfsSnapshots(cycleTag) {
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

  const varList = [
    'pressure_msl', 'precipitation', 'total_column_integrated_water_vapour', 'cape',
    'wind_speed_10m', 'wind_direction_10m', 'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
    'wind_speed_850hPa', 'wind_direction_850hPa', 'geopotential_height_850hPa', 'temperature_850hPa', 'relative_humidity_850hPa',
    'wind_speed_700hPa', 'wind_direction_700hPa', 'geopotential_height_700hPa', 'temperature_700hPa', 'relative_humidity_700hPa',
    'wind_speed_500hPa', 'wind_direction_500hPa', 'geopotential_height_500hPa', 'temperature_500hPa', 'relative_humidity_500hPa',
    'wind_speed_250hPa', 'wind_direction_250hPa', 'geopotential_height_250hPa', 'temperature_250hPa', 'relative_humidity_250hPa'
  ];

  const BATCH_SIZE = 47;
  const STAGGER_MS = 15000;
  const urls = [];
  for (let k = 0; k < reqLats.length; k += BATCH_SIZE) {
    const bLat = reqLats.slice(k, k + BATCH_SIZE).join(',');
    const bLon = reqLons.slice(k, k + BATCH_SIZE).join(',');
    urls.push(
      `${GFS_ENDPOINT}?latitude=${bLat}&longitude=${bLon}` +
      `&hourly=${varList.join(',')}&wind_speed_unit=ms&timeformat=unixtime` +
      `&past_days=7&forecast_days=7&timezone=GMT`
    );
  }

  console.log(`Fetching GFS Run ${cycleTag}: ${reqLats.length} nodes across ${urls.length} paced batches...`);
  const flatResults = [];
  for (let b = 0; b < urls.length; b++) {
    if (b > 0) await sleep(STAGGER_MS);
    const res = await fetchBatchWithCiRetry(urls[b], b, urls.length);
    if (Array.isArray(res)) flatResults.push(...res);
    else if (res) flatResults.push(res);
    console.log(`  Loaded batch ${b + 1}/${urls.length} (${flatResults.length}/${reqLats.length} nodes)`);
  }

  if (flatResults.length !== BASIN.nLat * BASIN.nLon) {
    throw new Error(`Node count mismatch: expected ${BASIN.nLat * BASIN.nLon}, got ${flatResults.length}`);
  }

  const times = flatResults[0].hourly.time;
  const numT = times.length;
  const numPts = flatResults.length;
  const totalLen = numPts * numT;
  const deg2rad = Math.PI / 180;

  const mslp = new Float32Array(totalLen);
  const prcp = new Float32Array(totalLen);
  const pwat = new Float32Array(totalLen);
  const cape = new Float32Array(totalLen);
  const hasPwat = Boolean(flatResults[0].hourly.total_column_integrated_water_vapour);
  const hasCape = Boolean(flatResults[0].hourly.cape);

  for (let idx = 0; idx < numPts; idx++) {
    const h = flatResults[idx].hourly;
    const base = idx * numT;
    let lastP = 1013.2, lastPw = 20, lastCape = 0;
    for (let t = 0; t < numT; t++) {
      lastP = safeVal(h.pressure_msl, t, lastP);
      lastPw = hasPwat ? Math.max(0, safeVal(h.total_column_integrated_water_vapour, t, lastPw)) : 0;
      lastCape = hasCape ? Math.max(0, safeVal(h.cape, t, lastCape)) : 0;
      mslp[base + t] = lastP;
      prcp[base + t] = Math.max(0, safeVal(h.precipitation, t, 0));
      pwat[base + t] = lastPw;
      cape[base + t] = lastCape;
    }
  }

  const commonHeader = {
    format: 'MTR2',
    modelId: 'gfs',
    modelName: 'NOAA GFS',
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
    hasPwat,
    hasCape,
    times
  };

  const surfaceBuf = packMtr2Binary(
    { ...commonHeader, kind: 'surface' },
    [
      { key: 'mslp', scale: 100, offset: 1000 },
      { key: 'prcp', scale: 100, offset: 0 },
      { key: 'pwat', scale: 100, offset: 0 },
      { key: 'cape', scale: 2, offset: 0 }
    ],
    [mslp, prcp, pwat, cape]
  );
  await fs.writeFile(path.join(DATA_DIR, 'surface.bin'), surfaceBuf);

  const levelFiles = {};
  for (const level of LEVELS) {
    const isSfc = level === '10m';
    const ghLevel = isSfc ? '500hPa' : level;
    const spdKey = `wind_speed_${level}`;
    const dirKey = `wind_direction_${level}`;
    const ghKey = `geopotential_height_${ghLevel}`;
    const tempKey = isSfc ? 'temperature_2m' : `temperature_${level}`;
    const rhKey = isSfc ? 'relative_humidity_2m' : `relative_humidity_${level}`;

    const u = new Float32Array(totalLen);
    const v = new Float32Array(totalLen);
    const gh = new Float32Array(totalLen);
    const temp = new Float32Array(totalLen);
    const td = new Float32Array(totalLen);
    const rh = new Float32Array(totalLen);

    for (let idx = 0; idx < numPts; idx++) {
      const h = flatResults[idx].hourly;
      const base = idx * numT;
      let lastS = 0, lastD = 0, lastZ = 5600, lastT = 10, lastRh = 50;

      for (let t = 0; t < numT; t++) {
        const s = safeVal(h[spdKey], t, lastS); lastS = s;
        const d = safeVal(h[dirKey], t, lastD); lastD = d;
        const zM = safeVal(h[ghKey], t, lastZ); lastZ = zM;
        const tC = safeVal(h[tempKey], t, lastT); lastT = tC;
        const rhPct = Math.max(1, Math.min(100, safeVal(h[rhKey], t, lastRh))); lastRh = rhPct;

        let tdC;
        if (isSfc && h.dew_point_2m && h.dew_point_2m[t] !== null && h.dew_point_2m[t] !== undefined) {
          tdC = h.dew_point_2m[t];
        } else {
          const gamma = (17.625 * tC) / (243.04 + tC) + Math.log(rhPct / 100);
          tdC = (243.04 * gamma) / (17.625 - gamma);
        }

        const rad = d * deg2rad;
        const pos = base + t;
        u[pos] = -s * Math.sin(rad);
        v[pos] = -s * Math.cos(rad);
        gh[pos] = zM * 0.1;
        temp[pos] = tC;
        td[pos] = tdC;
        rh[pos] = rhPct;
      }
    }

    const fname = `level-${level}.bin`;
    const lvlBuf = packMtr2Binary(
      { ...commonHeader, kind: 'level', level, ghLevel },
      [
        { key: 'u', scale: 100, offset: 0 },
        { key: 'v', scale: 100, offset: 0 },
        { key: 'gh', scale: 10, offset: 0 },
        { key: 'temp', scale: 100, offset: 0 },
        { key: 'td', scale: 100, offset: 0 },
        { key: 'rh', scale: 100, offset: 0 }
      ],
      [u, v, gh, temp, td, rh]
    );
    await fs.writeFile(path.join(DATA_DIR, fname), lvlBuf);
    levelFiles[level] = fname;
    console.log(`  Packed ${fname} (${(lvlBuf.byteLength / 1024).toFixed(0)} KB)`);
  }

  const manifest = {
    format: 'MTR2',
    modelId: 'gfs',
    modelName: 'NOAA GFS',
    cycleTag,
    generatedAt: Date.now(),
    nLat: BASIN.nLat,
    nLon: BASIN.nLon,
    numT,
    hasPwat,
    hasCape,
    surfaceFile: 'surface.bin',
    levelFiles
  };
  await fs.writeFile(path.join(DATA_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`GFS snapshot build complete for Run ${cycleTag}!`);
}

async function main() {
  await copyStaticAppFiles();

  const baseUrl = process.env.PAGES_BASE_URL || '';
  const forceRebuild = process.env.FORCE_REBUILD === 'true';
  const latestCycleTag = await resolveLatestCycleTag();
  console.log(`Target GFS Cycle: ${latestCycleTag} (forceRebuild=${forceRebuild})`);

  if (!forceRebuild) {
    const reused = await tryReuseDeployedData(baseUrl, latestCycleTag, false);
    if (reused) return;
  }

  try {
    await buildFreshGfsSnapshots(latestCycleTag);
  } catch (err) {
    console.error(`Fresh GFS build failed: ${err.message}`);
    const salvaged = await tryReuseDeployedData(baseUrl, latestCycleTag, true);
    if (!salvaged) {
      console.warn('Deploying static web UI without pre-built data/ (client fallback will handle initial load).');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
