/**
 * Model Tracers — Static Pages MTR2 Binary Loader, Capped Non-Stalling Live Fallback,
 * Along-Parcel Meteogram Extractor, Synoptic Contour Smoothing & RK2 Trajectory Engine
 */
(function (global) {
  'use strict';

  var EARTH_R = 6371000; // meters
  var SUBSTEPS = 4;      // 15-minute Petterssen RK2 sub-steps per hour
  var BASEMAP_CACHE_NAME = 'model-tracers-ne50m-v1';
  var BASEMAP_CACHE_KEY = 'https://model-tracers.local/ne50m-v1.json';
  var DOMAIN_CACHE_NAME = 'model-tracers-domain-v3';

  // Hard cap on any client-side retry wait so the UI NEVER stalls for hundreds of seconds
  var MAX_CLIENT_RETRY_WAIT_MS = 4800;

  // Primary grid (built by 6-hour GitHub Action) + Lightweight Fallback grid (<300 API weight total)
  var MOISTURE_BASIN_PRESET = {
    minLat: -10,
    maxLat: 65,
    minLon: -165,
    maxLon: -45,
    nLat: 21,
    nLon: 29,
    liveFallbackNLat: 15, // 15 x 19 = 285 nodes (safely below Open-Meteo 600/min cap!)
    liveFallbackNLon: 19,
    label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
  };

  var LEVEL_PRESSURE_HPA = {
    '10m': null, // uses local surface MSLP
    '850hPa': 850,
    '700hPa': 700,
    '500hPa': 500,
    '250hPa': 250
  };

  // Extensible Field Registry (ready for along-parcel meteograms, 3D omega, and CAPE/CIN)
  var FIELD_METADATA = {
    u:     { key: 'u',     label: 'Zonal Wind',          unit: 'm/s',   scope: 'level',  monotonic: false },
    v:     { key: 'v',     label: 'Meridional Wind',     unit: 'm/s',   scope: 'level',  monotonic: false },
    gh:    { key: 'gh',    label: 'Geopotential Height', unit: 'dam',   scope: 'level',  monotonic: false },
    temp:  { key: 'temp',  label: 'Temperature',         unit: '°C',    scope: 'level',  monotonic: false },
    td:    { key: 'td',    label: 'Dewpoint',            unit: '°C',    scope: 'level',  monotonic: false },
    rh:    { key: 'rh',    label: 'Relative Humidity',   unit: '%',     scope: 'level',  monotonic: true, clampMin: 0, clampMax: 100 },
    mslp:  { key: 'mslp',  label: 'Mean Sea Level Pres', unit: 'hPa',   scope: 'column', monotonic: false },
    prcp:  { key: 'prcp',  label: 'Precipitation Rate',  unit: 'mm/hr', scope: 'column', monotonic: true, clampMin: 0 },
    pwat:  { key: 'pwat',  label: 'Precipitable Water',  unit: 'mm',    scope: 'column', monotonic: true, clampMin: 0 },
    // Pre-registered slots for upcoming 3D vertical motion & convective meteogram upgrades
    omega: { key: 'omega', label: 'Vertical Velocity',   unit: 'Pa/s',  scope: 'level',  monotonic: false },
    cape:  { key: 'cape',  label: 'CAPE',                unit: 'J/kg',  scope: 'column', monotonic: true, clampMin: 0 },
    cin:   { key: 'cin',   label: 'Convective Inhib.',   unit: 'J/kg',  scope: 'column', monotonic: false }
  };

  var MODEL_REGISTRY = {
    gfs: {
      id: 'gfs',
      name: 'NOAA GFS',
      endpoint: 'https://api.open-meteo.com/v1/gfs',
      staticDataDir: './data',
      metaUrls: [
        'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
        'https://openmeteo.s3.amazonaws.com/data/ncep_gfs025/static/meta.json'
      ],
      pastDays: 7,
      forecastDays: 7,
      availabilityLagSec: 4 * 3600 + 15 * 60
    }
  };

  // In-memory stores for instant level switching and future 3D multi-level trajectories
  var loadedLevels = {};         // key: modelId + '_' + cycleTag + '_' + level -> DomainDataset
  var sharedSurfaceColumns = null;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function formatUnixCycleTag(unixSec) {
    var d = new Date(unixSec * 1000);
    var yyyy = d.getUTCFullYear();
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    var dd = String(d.getUTCDate()).padStart(2, '0');
    var hh = String(Math.floor(d.getUTCHours() / 6) * 6).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd + 'T' + hh + 'Z';
  }

  function estimateExpectedCycleTag(modelCfg) {
    var lagSec = modelCfg.availabilityLagSec || 15300;
    return formatUnixCycleTag(Math.floor(Date.now() / 1000) - lagSec);
  }

  async function resolveLatestModelCycle(modelCfg) {
    var fallbackTag = estimateExpectedCycleTag(modelCfg);
    if (!modelCfg.metaUrls || !modelCfg.metaUrls.length) return fallbackTag;

    for (var i = 0; i < modelCfg.metaUrls.length; i++) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 2500);
      try {
        var res = await fetch(modelCfg.metaUrls[i], { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (res.ok) {
          var meta = await res.json();
          if (meta && typeof meta.last_run_initialisation_time === 'number' && meta.last_run_initialisation_time > 1700000000) {
            return formatUnixCycleTag(meta.last_run_initialisation_time);
          }
        }
      } catch (e) {
        clearTimeout(timer);
      }
    }
    return fallbackTag;
  }

  function findClosestNowIdx(times) {
    var nowSec = Math.floor(Date.now() / 1000);
    var nowIdx = Math.floor(times.length / 2);
    var bestDiff = Infinity;
    for (var ti = 0; ti < times.length; ti++) {
      var diff = Math.abs(times[ti] - nowSec);
      if (diff < bestDiff) { bestDiff = diff; nowIdx = ti; }
    }
    return nowIdx;
  }

  function attachUnifiedFields(domainObj) {
    var fields = domainObj.fields || {};
    var coreKeys = ['u', 'v', 'gh', 'mslp', 'temp', 'td', 'rh', 'prcp', 'pwat'];
    for (var i = 0; i < coreKeys.length; i++) {
      var k = coreKeys[i];
      if (domainObj[k] && !fields[k]) fields[k] = domainObj[k];
      else if (fields[k] && !domainObj[k]) domainObj[k] = fields[k];
    }
    domainObj.fields = fields;
    domainObj.nowIdx = findClosestNowIdx(domainObj.times);
    loadedLevels[domainObj.modelId + '_' + domainObj.cycleTag + '_' + domainObj.level] = domainObj;
    return domainObj;
  }

  // --- 1. MTR2 STATIC BINARY DECODER (GITHUB PAGES 6-HOUR SNAPSHOTS) ---
  function unpackMtr2Buffer(buf) {
    var dv = new DataView(buf);
    if (buf.byteLength < 16 ||
        dv.getUint8(0) !== 0x4d || dv.getUint8(1) !== 0x54 ||
        dv.getUint8(2) !== 0x52 || dv.getUint8(3) !== 0x32) {
      throw new Error('Invalid MTR2 binary header.');
    }
    var hdrLen = dv.getUint32(4, true);
    var hdrJson = new TextDecoder().decode(new Uint8Array(buf, 8, hdrLen));
    var meta = JSON.parse(hdrJson);
    var payloadOffset = Math.ceil((8 + hdrLen) / 4) * 4;

    var totalLen = meta.nLat * meta.nLon * meta.times.length;
    var fields = {};
    var cursor = payloadOffset;

    for (var f = 0; f < meta.fields.length; f++) {
      var def = meta.fields[f];
      var out = new Float32Array(totalLen);
      var invScale = 1 / (def.scale || 1);
      var offset = def.offset || 0;
      for (var i = 0; i < totalLen; i++) {
        out[i] = offset + dv.getInt16(cursor, true) * invScale;
        cursor += 2;
      }
      fields[def.key] = out;
    }
    return { meta: meta, fields: fields };
  }

  async function tryLoadStaticPagesSnapshot(modelCfg, level, bustHttpCache, onLog) {
    if (!modelCfg.staticDataDir) return null;
    var q = bustHttpCache ? ('?t=' + Date.now()) : '';
    try {
      var manRes = await fetch(modelCfg.staticDataDir + '/manifest.json' + q, {
        cache: bustHttpCache ? 'no-cache' : 'default'
      });
      if (!manRes.ok) return null;
      var manifest = await manRes.json();
      if (!manifest || manifest.format !== 'MTR2' || !manifest.levelFiles || !manifest.levelFiles[level]) {
        return null;
      }

      var memKey = modelCfg.id + '_' + manifest.cycleTag + '_' + level;
      if (loadedLevels[memKey]) {
        return loadedLevels[memKey];
      }

      // Reuse already-unpacked surface.bin if cycleTag matches
      var needSurface = !sharedSurfaceColumns ||
                        sharedSurfaceColumns.cycleTag !== manifest.cycleTag ||
                        sharedSurfaceColumns.nLat !== manifest.nLat;

      var fetches = [
        fetch(modelCfg.staticDataDir + '/' + manifest.levelFiles[level] + q).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status + ' loading ' + manifest.levelFiles[level]);
          return r.arrayBuffer();
        })
      ];

      if (needSurface) {
        fetches.push(
          fetch(modelCfg.staticDataDir + '/' + manifest.surfaceFile + q).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status + ' loading ' + manifest.surfaceFile);
            return r.arrayBuffer();
          })
        );
      }

      var buffers = await Promise.all(fetches);
      var lvlDecoded = unpackMtr2Buffer(buffers[0]);

      if (needSurface) {
        var sfcDecoded = unpackMtr2Buffer(buffers[1]);
        sharedSurfaceColumns = {
          cycleTag: manifest.cycleTag,
          nLat: manifest.nLat,
          nLon: manifest.nLon,
          times: sfcDecoded.meta.times,
          mslp: sfcDecoded.fields.mslp,
          prcp: sfcDecoded.fields.prcp,
          pwat: sfcDecoded.fields.pwat,
          hasPwat: sfcDecoded.meta.hasPwat !== false
        };
      }

      var m = lvlDecoded.meta;
      var combinedFields = Object.assign({}, lvlDecoded.fields, {
        mslp: sharedSurfaceColumns.mslp,
        prcp: sharedSurfaceColumns.prcp,
        pwat: sharedSurfaceColumns.pwat
      });

      var domainObj = attachUnifiedFields({
        modelId: m.modelId || modelCfg.id,
        modelName: m.modelName || modelCfg.name,
        cycleTag: manifest.cycleTag,
        sourceType: 'pages-cache',
        fromCache: true,
        domainLabel: m.domainLabel || MOISTURE_BASIN_PRESET.label,
        minLat: m.minLat, maxLat: m.maxLat, minLon: m.minLon, maxLon: m.maxLon,
        dLat: m.dLat, dLon: m.dLon, nLat: m.nLat, nLon: m.nLon,
        level: level,
        ghLevel: m.ghLevel || (level === '10m' ? '500hPa' : level),
        hasPwat: sharedSurfaceColumns.hasPwat,
        times: m.times,
        fields: combinedFields
      });

      writeCachedDomain(domainObj);
      if (onLog) {
        onLog('Loaded pre-built Pages snapshot for ' + level + ' (Run ' + manifest.cycleTag + ', ' +
          m.nLat + '×' + m.nLon + ' grid) with 0 API calls.', 'log-ok');
      }
      return domainObj;
    } catch (e) {
      return null;
    }
  }

  // --- 2. BROWSER CACHESTORAGE PERSISTENCE ---
  function domainCacheUrl(modelId, level) {
    return 'https://model-tracers.local/domain-v3/' + modelId + '/' + level + '.bin';
  }

  async function readCachedDomain(modelId, level) {
    if (!global.caches) return null;
    try {
      var cache = await caches.open(DOMAIN_CACHE_NAME);
      var hit = await cache.match(domainCacheUrl(modelId, level));
      if (!hit) return null;

      var buf = await hit.arrayBuffer();
      var viewDV = new DataView(buf);
      var hdrLen = viewDV.getUint32(0, true);
      var hdrBytes = new Uint8Array(buf, 4, hdrLen);
      var meta = JSON.parse(new TextDecoder().decode(hdrBytes));

      var dataOffset = Math.ceil((4 + hdrLen) / 4) * 4;
      var totalLen = meta.nLat * meta.nLon * meta.times.length;
      var fieldKeys = meta.fieldKeys || ['u', 'v', 'gh', 'mslp', 'temp', 'td', 'rh', 'prcp', 'pwat'];
      var floats = new Float32Array(buf, dataOffset, totalLen * fieldKeys.length);

      var fields = {};
      for (var k = 0; k < fieldKeys.length; k++) {
        fields[fieldKeys[k]] = floats.subarray(k * totalLen, (k + 1) * totalLen);
      }

      return attachUnifiedFields({
        modelId: meta.modelId,
        modelName: meta.modelName,
        cycleTag: meta.cycleTag,
        cachedAt: meta.cachedAt,
        sourceType: 'local-cache',
        fromCache: true,
        domainLabel: meta.domainLabel,
        minLat: meta.minLat, maxLat: meta.maxLat, minLon: meta.minLon, maxLon: meta.maxLon,
        dLat: meta.dLat, dLon: meta.dLon, nLat: meta.nLat, nLon: meta.nLon,
        level: meta.level, ghLevel: meta.ghLevel,
        hasPwat: meta.hasPwat !== false,
        times: meta.times,
        fields: fields
      });
    } catch (e) {
      return null;
    }
  }

  async function writeCachedDomain(domainObj) {
    if (!global.caches) return;
    try {
      var fieldKeys = Object.keys(domainObj.fields);
      var meta = {
        modelId: domainObj.modelId,
        modelName: domainObj.modelName,
        cycleTag: domainObj.cycleTag,
        cachedAt: Date.now(),
        domainLabel: domainObj.domainLabel,
        minLat: domainObj.minLat, maxLat: domainObj.maxLat,
        minLon: domainObj.minLon, maxLon: domainObj.maxLon,
        dLat: domainObj.dLat, dLon: domainObj.dLon,
        nLat: domainObj.nLat, nLon: domainObj.nLon,
        level: domainObj.level, ghLevel: domainObj.ghLevel,
        hasPwat: domainObj.hasPwat,
        fieldKeys: fieldKeys,
        times: domainObj.times
      };

      var hdrBytes = new TextEncoder().encode(JSON.stringify(meta));
      var hdrLen = hdrBytes.byteLength;
      var headerTotal = Math.ceil((4 + hdrLen) / 4) * 4;

      var totalLen = domainObj.u.length;
      var totalBytes = headerTotal + totalLen * fieldKeys.length * 4;
      var buf = new ArrayBuffer(totalBytes);

      new DataView(buf).setUint32(0, hdrLen, true);
      new Uint8Array(buf, 4, hdrLen).set(hdrBytes);

      var outFloats = new Float32Array(buf, headerTotal, totalLen * fieldKeys.length);
      for (var k = 0; k < fieldKeys.length; k++) {
        outFloats.set(domainObj.fields[fieldKeys[k]], k * totalLen);
      }

      var cache = await caches.open(DOMAIN_CACHE_NAME);
      await cache.put(
        domainCacheUrl(domainObj.modelId, domainObj.level),
        new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } })
      );
    } catch (e) { /* Ignore quota limits */ }
  }

  // --- 3. CAPPED NON-STALLING CLIENT FETCH (NEVER WAITS HUNDREDS OF SECONDS) ---
  async function fetchJsonCapped(url, maxRetries, onLog) {
    var attempt = 0;
    while (attempt <= maxRetries) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 18000);
      try {
        var res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);

        if (res.status === 429) {
          var retryHeader = parseFloat(res.headers.get('Retry-After'));
          // If Open-Meteo signals an extended hourly cooldown (>8s), abort immediately — never freeze UI!
          if ((!isNaN(retryHeader) && retryHeader > 8) || attempt >= maxRetries) {
            var quotaErr = new Error(
              'Open-Meteo rate limit active on this IP' +
              (!isNaN(retryHeader) ? ' (' + Math.round(retryHeader) + 's window)' : '') +
              '. Run the GitHub Actions GFS Cache workflow for zero-limit static loading.'
            );
            quotaErr.status = 429;
            quotaErr.isRateLimit = true;
            throw quotaErr;
          }
          var waitMs = Math.min(MAX_CLIENT_RETRY_WAIT_MS, 2200 * (attempt + 1) + Math.round(Math.random() * 500));
          if (onLog) onLog('HTTP 429 — brief retry in ' + (waitMs / 1000).toFixed(1) + 's...');
          await sleep(waitMs);
          attempt++;
          continue;
        }

        if (!res.ok) {
          var txt = await res.text();
          var httpErr = new Error('HTTP ' + res.status + ': ' + txt.slice(0, 120));
          httpErr.status = res.status;
          throw httpErr;
        }
        return await res.json();
      } catch (err) {
        clearTimeout(timer);
        if (err && (err.isRateLimit || err.status === 400)) throw err;
        if (attempt >= maxRetries) throw err;
        await sleep(1200 * (attempt + 1));
        attempt++;
      }
    }
  }

  // Sequential 1-worker pacing for live browser fallback eliminates burst 429 spikes
  async function fetchSequentialBatches(urls, staggerMs, onProgress, onLog) {
    var results = new Array(urls.length);
    for (var i = 0; i < urls.length; i++) {
      if (i > 0) await sleep(staggerMs);
      results[i] = await fetchJsonCapped(urls[i], 1, onLog);
      if (onProgress) onProgress(i + 1, urls.length);
    }
    return results;
  }

  // --- 4. 1:50m NATURAL EARTH VECTOR BASEMAP LOADER ---
  function simplifyRing(ring, tol, closePoly) {
    var out = [];
    var prevLat = -999, prevLon = -999;
    var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;

    for (var i = 0; i < ring.length; i++) {
      var lon = Math.round(ring[i][0] * 100) / 100;
      var lat = Math.round(ring[i][1] * 100) / 100;
      var isEnd = (i === 0 || i === ring.length - 1);
      if (!isEnd && Math.abs(lat - prevLat) < tol && Math.abs(lon - prevLon) < tol) continue;
      out.push(lat, lon);
      prevLat = lat; prevLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    var minLen = closePoly ? 6 : 4;
    if (out.length < minLen) return null;
    return [
      Math.round(minLat * 10) / 10,
      Math.round(maxLat * 10) / 10,
      Math.round(minLon * 10) / 10,
      Math.round(maxLon * 10) / 10,
      out
    ];
  }

  function extractPolys(gj, tol) {
    if (!gj || !gj.features) return [];
    var polys = [];
    gj.features.forEach(function (f) {
      if (!f.geometry) return;
      var g = f.geometry;
      var list = g.type === 'Polygon' ? [g.coordinates] :
                 g.type === 'MultiPolygon' ? g.coordinates : [];
      list.forEach(function (rings) {
        if (!rings || !rings[0]) return;
        var s = simplifyRing(rings[0], tol, true);
        if (s) polys.push(s);
      });
    });
    return polys;
  }

  function extractLines(gj, tol) {
    if (!gj || !gj.features) return [];
    var lines = [];
    gj.features.forEach(function (f) {
      if (!f.geometry) return;
      var g = f.geometry;
      var list = g.type === 'LineString' ? [g.coordinates] :
                 g.type === 'MultiLineString' ? g.coordinates : [];
      list.forEach(function (ring) {
        var s = simplifyRing(ring, tol, false);
        if (s) lines.push(s);
      });
    });
    return lines;
  }

  async function loadNaturalEarthBasemap(onLog) {
    if (global.caches) {
      try {
        var cache = await caches.open(BASEMAP_CACHE_NAME);
        var hit = await cache.match(BASEMAP_CACHE_KEY);
        if (hit) {
          if (onLog) onLog('Loaded 1:50m Natural Earth basemap from local cache.', 'log-ok');
          return await hit.json();
        }
      } catch (e) { /* Ignore cache permission errors */ }
    }

    if (onLog) onLog('Downloading 1:50m Natural Earth vector geography (first-time setup)...');
    var base = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
    var files = [
      'ne_50m_land.geojson',
      'ne_50m_lakes.geojson',
      'ne_50m_rivers_lake_centerlines.geojson',
      'ne_50m_coastline.geojson',
      'ne_50m_admin_0_boundary_lines_land.geojson',
      'ne_50m_admin_1_states_provinces_lines.geojson'
    ];

    var rawGeoJsons = await Promise.all(files.map(function (fname) {
      return fetchJsonCapped(base + fname, 1, onLog).catch(function () { return null; });
    }));

    var compiled = {
      land: extractPolys(rawGeoJsons[0], 0.05),
      lakes: extractPolys(rawGeoJsons[1], 0.04),
      rivers: extractLines(rawGeoJsons[2], 0.05),
      coast: extractLines(rawGeoJsons[3], 0.03),
      borders: extractLines(rawGeoJsons[4], 0.03),
      states: extractLines(rawGeoJsons[5], 0.025)
    };

    if (compiled.coast.length && global.caches) {
      try {
        var cacheWrite = await caches.open(BASEMAP_CACHE_NAME);
        await cacheWrite.put(
          BASEMAP_CACHE_KEY,
          new Response(JSON.stringify(compiled), { headers: { 'Content-Type': 'application/json' } })
        );
      } catch (e) { /* Ignore quota blocks */ }
    }

    if (onLog) onLog('1:50m Natural Earth basemap ready & cached.', 'log-ok');
    return compiled;
  }

  // --- 5. THREE-TIER MODEL DOMAIN ORCHESTRATOR ---
  function safeVal(arr, t, fallback) {
    if (!arr) return fallback;
    if (arr[t] !== null && arr[t] !== undefined) return arr[t];
    if (t > 0 && arr[t - 1] !== null && arr[t - 1] !== undefined) return arr[t - 1];
    return fallback;
  }

  async function fetchModelDomain(opts, onLog, onProgress) {
    var modelCfg = MODEL_REGISTRY[opts.modelId] || MODEL_REGISTRY.gfs;
    var level = opts.level || '700hPa';
    var forceRefresh = !!opts.forceRefresh;
    var isSurface = (level === '10m');

    // Tier 1: Static GitHub Pages 6-Hour Binary Snapshot (0 Open-Meteo API calls!)
    var pagesSnapshot = await tryLoadStaticPagesSnapshot(modelCfg, level, forceRefresh, onLog);
    if (pagesSnapshot) {
      return pagesSnapshot;
    }

    // Check expected cycle & local browser CacheStorage
    var latestCycleTag = await resolveLatestModelCycle(modelCfg);
    var cached = await readCachedDomain(modelCfg.id, level);

    if (!forceRefresh && cached && cached.cycleTag === latestCycleTag) {
      if (onLog) onLog('Loaded cached ' + modelCfg.name + ' ' + level + ' (Run ' + cached.cycleTag + ').', 'log-ok');
      return cached;
    }

    // Tier 3: Lightweight Live Browser Fallback (15x19 = 285 nodes — <50% of 600/min quota!)
    var minLat = MOISTURE_BASIN_PRESET.minLat;
    var maxLat = MOISTURE_BASIN_PRESET.maxLat;
    var minLon = MOISTURE_BASIN_PRESET.minLon;
    var maxLon = MOISTURE_BASIN_PRESET.maxLon;
    var nLat = MOISTURE_BASIN_PRESET.liveFallbackNLat;
    var nLon = MOISTURE_BASIN_PRESET.liveFallbackNLon;
    var dLat = (maxLat - minLat) / (nLat - 1);
    var dLon = (maxLon - minLon) / (nLon - 1);

    if (onLog) {
      onLog('Static ./data/ snapshot not found — running lightweight live fallback (' +
        nLat + '×' + nLon + ' = ' + (nLat * nLon) + ' pts) for ' + level + '...');
    }

    var reqLats = [], reqLons = [];
    for (var r = 0; r < nLat; r++) {
      var latStr = (minLat + r * dLat).toFixed(2);
      for (var c = 0; c < nLon; c++) {
        reqLats.push(latStr);
        reqLons.push((minLon + c * dLon).toFixed(2));
      }
    }

    var spdVar = 'wind_speed_' + level;
    var dirVar = 'wind_direction_' + level;
    var ghLevel = isSurface ? '500hPa' : level;
    var ghVar = 'geopotential_height_' + ghLevel;
    var tempVar = isSurface ? 'temperature_2m' : ('temperature_' + level);
    var rhVar = isSurface ? 'relative_humidity_2m' : ('relative_humidity_' + level);
    var pwatVar = 'total_column_integrated_water_vapour';

    var reuseColumns = !forceRefresh &&
      sharedSurfaceColumns &&
      sharedSurfaceColumns.cycleTag === latestCycleTag &&
      sharedSurfaceColumns.nLat === nLat;

    var varList = [spdVar, dirVar, ghVar, tempVar, rhVar];
    if (isSurface) varList.push('dew_point_2m');
    if (!reuseColumns) varList.push('pressure_msl', 'precipitation', pwatVar);

    // 5 sequential batches of 57 coordinates
    var batchSize = 57;
    var urls = [];
    for (var k = 0; k < reqLats.length; k += batchSize) {
      urls.push(
        modelCfg.endpoint + '?latitude=' + reqLats.slice(k, k + batchSize).join(',') +
        '&longitude=' + reqLons.slice(k, k + batchSize).join(',') +
        '&hourly=' + varList.join(',') +
        '&wind_speed_unit=ms&timeformat=unixtime' +
        '&past_days=' + modelCfg.pastDays +
        '&forecast_days=' + modelCfg.forecastDays +
        '&timezone=GMT'
      );
    }

    var batchResults;
    try {
      batchResults = await fetchSequentialBatches(urls, 450, onProgress, onLog);
    } catch (err) {
      if (cached) {
        if (onLog) onLog('Live fallback unavailable (' + err.message + ') — serving cached Run ' + cached.cycleTag + '.', 'log-err');
        return cached;
      }
      throw err;
    }

    var flatResults = [];
    batchResults.forEach(function (res) {
      if (Array.isArray(res)) flatResults = flatResults.concat(res);
      else if (res) flatResults.push(res);
    });

    var times = flatResults[0].hourly.time;
    var numT = times.length;
    var numPts = flatResults.length;
    var totalLen = numPts * numT;

    var u = new Float32Array(totalLen);
    var v = new Float32Array(totalLen);
    var gh = new Float32Array(totalLen);
    var temp = new Float32Array(totalLen);
    var td = new Float32Array(totalLen);
    var rh = new Float32Array(totalLen);
    var mslp = reuseColumns ? new Float32Array(sharedSurfaceColumns.mslp) : new Float32Array(totalLen);
    var prcp = reuseColumns ? new Float32Array(sharedSurfaceColumns.prcp) : new Float32Array(totalLen);
    var pwat = reuseColumns ? new Float32Array(sharedSurfaceColumns.pwat) : new Float32Array(totalLen);
    var hasPwat = reuseColumns ? sharedSurfaceColumns.hasPwat : Boolean(flatResults[0].hourly[pwatVar]);

    var deg2rad = Math.PI / 180;
    for (var idx = 0; idx < numPts; idx++) {
      var h = flatResults[idx].hourly;
      var baseIdx = idx * numT;
      var lastS = 0, lastD = 0, lastGh = 5600, lastP = 1013.2, lastT = 10, lastRh = 50, lastPw = 20;

      for (var t = 0; t < numT; t++) {
        var s = safeVal(h[spdVar], t, lastS); lastS = s;
        var d = safeVal(h[dirVar], t, lastD); lastD = d;
        var zMeters = safeVal(h[ghVar], t, lastGh); lastGh = zMeters;
        var tVal = safeVal(h[tempVar], t, lastT); lastT = tVal;
        var rhVal = Math.max(1, Math.min(100, safeVal(h[rhVar], t, lastRh))); lastRh = rhVal;

        var tdVal;
        if (isSurface && h.dew_point_2m && h.dew_point_2m[t] !== null && h.dew_point_2m[t] !== undefined) {
          tdVal = h.dew_point_2m[t];
        } else {
          var gamma = (17.625 * tVal) / (243.04 + tVal) + Math.log(rhVal / 100);
          tdVal = (243.04 * gamma) / (17.625 - gamma);
        }

        var rad = d * deg2rad;
        var pos = baseIdx + t;
        u[pos] = -s * Math.sin(rad);
        v[pos] = -s * Math.cos(rad);
        gh[pos] = zMeters * 0.1;
        temp[pos] = tVal;
        td[pos] = tdVal;
        rh[pos] = rhVal;

        if (!reuseColumns) {
          lastP = safeVal(h.pressure_msl, t, lastP);
          lastPw = hasPwat ? Math.max(0, safeVal(h[pwatVar], t, lastPw)) : 0;
          mslp[pos] = lastP;
          prcp[pos] = Math.max(0, safeVal(h.precipitation, t, 0));
          pwat[pos] = lastPw;
        }
      }
    }

    if (!reuseColumns) {
      sharedSurfaceColumns = {
        cycleTag: latestCycleTag,
        nLat: nLat,
        nLon: nLon,
        times: times,
        mslp: mslp,
        prcp: prcp,
        pwat: pwat,
        hasPwat: hasPwat
      };
    }

    var domainObj = attachUnifiedFields({
      modelId: modelCfg.id,
      modelName: modelCfg.name,
      cycleTag: latestCycleTag,
      sourceType: 'live-fallback',
      fromCache: false,
      domainLabel: MOISTURE_BASIN_PRESET.label,
      minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon,
      dLat: dLat, dLon: dLon, nLat: nLat, nLon: nLon,
      level: level, ghLevel: ghLevel,
      hasPwat: hasPwat,
      times: times,
      fields: { u: u, v: v, gh: gh, mslp: mslp, temp: temp, td: td, rh: rh, prcp: prcp, pwat: pwat }
    });

    writeCachedDomain(domainObj);
    return domainObj;
  }

  // --- 6. SPATIAL-TEMPORAL INTERPOLATION ---
  function catmullRom(p0, p1, p2, p3, t, monotonic) {
    var t2 = t * t, t3 = t2 * t;
    var val = 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
    if (monotonic) {
      var lo = p1 < p2 ? p1 : p2;
      var hi = p1 > p2 ? p1 : p2;
      if (val < lo) val = lo;
      else if (val > hi) val = hi;
    }
    return val;
  }

  function bilerpField(wf, arr, lat, lon, tFloat) {
    if (!wf || !arr || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var fi = (lat - wf.minLat) / wf.dLat;
    var fj = (lon - wf.minLon) / wf.dLon;
    var i0 = Math.min(nLat - 2, Math.max(0, Math.floor(fi)));
    var j0 = Math.min(nLon - 2, Math.max(0, Math.floor(fj)));
    var wi = fi - i0, wj = fj - j0;

    var t0 = Math.min(numT - 2, Math.max(0, Math.floor(tFloat)));
    var wt = tFloat - t0;

    function slice(t) {
      var c00 = arr[(i0 * nLon + j0) * numT + t];
      var c01 = arr[(i0 * nLon + j0 + 1) * numT + t];
      var c10 = arr[((i0 + 1) * nLon + j0) * numT + t];
      var c11 = arr[((i0 + 1) * nLon + j0 + 1) * numT + t];
      return (1 - wi) * ((1 - wj) * c00 + wj * c01) + wi * ((1 - wj) * c10 + wj * c11);
    }
    return wt === 0 ? slice(t0) : ((1 - wt) * slice(t0) + wt * slice(t0 + 1));
  }

  function bicubicField(wf, arr, lat, lon, tIdx, clampMin, clampMax, monotonic) {
    if (!wf || !arr || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var fy = (lat - wf.minLat) / wf.dLat;
    var fx = (lon - wf.minLon) / wf.dLon;

    var i1 = Math.min(nLat - 2, Math.max(0, Math.floor(fy)));
    var j1 = Math.min(nLon - 2, Math.max(0, Math.floor(fx)));
    var ty = fy - i1, tx = fx - j1;

    var i0 = Math.max(0, i1 - 1), i2 = Math.min(nLat - 1, i1 + 1), i3 = Math.min(nLat - 1, i1 + 2);
    var j0 = Math.max(0, j1 - 1), j2 = Math.min(nLon - 1, j1 + 1), j3 = Math.min(nLon - 1, j1 + 2);

    function rowEval(r) {
      var b = r * nLon;
      return catmullRom(
        arr[(b + j0) * numT + tIdx],
        arr[(b + j1) * numT + tIdx],
        arr[(b + j2) * numT + tIdx],
        arr[(b + j3) * numT + tIdx],
        tx,
        monotonic
      );
    }

    var val = catmullRom(rowEval(i0), rowEval(i1), rowEval(i2), rowEval(i3), ty, monotonic);
    if (clampMin !== undefined && clampMin !== null && val < clampMin) val = clampMin;
    if (clampMax !== undefined && clampMax !== null && val > clampMax) val = clampMax;
    return val;
  }

  var scratchHoriz = new Float32Array(0);
  var scratchJ0 = new Int32Array(0), scratchJ1 = new Int32Array(0), scratchJ2 = new Int32Array(0), scratchJ3 = new Int32Array(0);
  var scratchWx0 = new Float32Array(0), scratchWx1 = new Float32Array(0), scratchWx2 = new Float32Array(0), scratchWx3 = new Float32Array(0);

  function sampleRasterBicubic(wf, fieldArr, tIdx, visBounds, rowLats, outW, outH, clampMin, clampMax, monotonic, outBuf) {
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;

    if (scratchHoriz.length < nLat * outW) scratchHoriz = new Float32Array(nLat * outW);
    if (scratchJ0.length < outW) {
      scratchJ0 = new Int32Array(outW); scratchJ1 = new Int32Array(outW);
      scratchJ2 = new Int32Array(outW); scratchJ3 = new Int32Array(outW);
      scratchWx0 = new Float32Array(outW); scratchWx1 = new Float32Array(outW);
      scratchWx2 = new Float32Array(outW); scratchWx3 = new Float32Array(outW);
    }

    var lonSpan = visBounds.maxLon - visBounds.minLon;
    for (var px = 0; px < outW; px++) {
      var lon = visBounds.minLon + (px / (outW - 1)) * lonSpan;
      var fx = Math.max(0, Math.min(nLon - 1, (lon - wf.minLon) / wf.dLon));
      var j1 = Math.min(nLon - 2, Math.max(0, Math.floor(fx)));
      var tx = fx - j1;
      var tx2 = tx * tx, tx3 = tx2 * tx;

      scratchJ0[px] = Math.max(0, j1 - 1);
      scratchJ1[px] = j1;
      scratchJ2[px] = Math.min(nLon - 1, j1 + 1);
      scratchJ3[px] = Math.min(nLon - 1, j1 + 2);

      scratchWx0[px] = 0.5 * (-tx + 2 * tx2 - tx3);
      scratchWx1[px] = 0.5 * (2 - 5 * tx2 + 3 * tx3);
      scratchWx2[px] = 0.5 * (tx + 4 * tx2 - 3 * tx3);
      scratchWx3[px] = 0.5 * (-tx2 + tx3);
    }

    for (var r = 0; r < nLat; r++) {
      var rBase = r * nLon;
      var hBase = r * outW;
      for (var x = 0; x < outW; x++) {
        var v0 = fieldArr[(rBase + scratchJ0[x]) * numT + tIdx];
        var v1 = fieldArr[(rBase + scratchJ1[x]) * numT + tIdx];
        var v2 = fieldArr[(rBase + scratchJ2[x]) * numT + tIdx];
        var v3 = fieldArr[(rBase + scratchJ3[x]) * numT + tIdx];
        var hVal = scratchWx0[x] * v0 + scratchWx1[x] * v1 + scratchWx2[x] * v2 + scratchWx3[x] * v3;
        if (monotonic) {
          var hLo = v1 < v2 ? v1 : v2;
          var hHi = v1 > v2 ? v1 : v2;
          if (hVal < hLo) hVal = hLo;
          else if (hVal > hHi) hVal = hHi;
        }
        scratchHoriz[hBase + x] = hVal;
      }
    }

    var hasMin = (clampMin !== undefined && clampMin !== null);
    var hasMax = (clampMax !== undefined && clampMax !== null);

    for (var py = 0; py < outH; py++) {
      var lat = rowLats[py];
      var fy = Math.max(0, Math.min(nLat - 1, (lat - wf.minLat) / wf.dLat));
      var i1 = Math.min(nLat - 2, Math.max(0, Math.floor(fy)));
      var ty = fy - i1;
      var ty2 = ty * ty, ty3 = ty2 * ty;

      var wy0 = 0.5 * (-ty + 2 * ty2 - ty3);
      var wy1 = 0.5 * (2 - 5 * ty2 + 3 * ty3);
      var wy2 = 0.5 * (ty + 4 * ty2 - 3 * ty3);
      var wy3 = 0.5 * (-ty2 + ty3);

      var row0 = Math.max(0, i1 - 1) * outW;
      var row1 = i1 * outW;
      var row2 = Math.min(nLat - 1, i1 + 1) * outW;
      var row3 = Math.min(nLat - 1, i1 + 2) * outW;
      var outBase = py * outW;

      for (var c = 0; c < outW; c++) {
        var s0 = scratchHoriz[row0 + c];
        var s1 = scratchHoriz[row1 + c];
        var s2 = scratchHoriz[row2 + c];
        var s3 = scratchHoriz[row3 + c];
        var val = wy0 * s0 + wy1 * s1 + wy2 * s2 + wy3 * s3;
        if (monotonic) {
          var vLo = s1 < s2 ? s1 : s2;
          var vHi = s1 > s2 ? s1 : s2;
          if (val < vLo) val = vLo;
          else if (val > vHi) val = vHi;
        }
        if (hasMin && val < clampMin) val = clampMin;
        if (hasMax && val > clampMax) val = clampMax;
        outBuf[outBase + c] = val;
      }
    }
    return outBuf;
  }

  // --- 7. PETTERSSEN (RK2) TRAJECTORY PHYSICS (UNCHANGED) ---
  function getWindAt(wf, lat, lon, tFloat) {
    var u = bilerpField(wf, wf.u, lat, lon, tFloat);
    if (u === null) return null;
    var v = bilerpField(wf, wf.v, lat, lon, tFloat);
    return { u: u, v: v };
  }

  function stepPetterssen(wf, lat, lon, tFloat, dtHours) {
    var dtSec = dtHours * 3600;
    var w1 = getWindAt(wf, lat, lon, tFloat);
    if (!w1) return null;

    var cos1 = Math.max(0.05, Math.cos(lat * Math.PI / 180));
    var latPred = lat + ((w1.v * dtSec) / EARTH_R) * (180 / Math.PI);
    var lonPred = lon + ((w1.u * dtSec) / (EARTH_R * cos1)) * (180 / Math.PI);

    var w2 = getWindAt(wf, latPred, lonPred, tFloat + dtHours);
    if (!w2) return null;

    var uAvg = 0.5 * (w1.u + w2.u);
    var vAvg = 0.5 * (w1.v + w2.v);
    var cosMid = Math.max(0.05, Math.cos(0.5 * (lat + latPred) * Math.PI / 180));

    return {
      lat: lat + ((vAvg * dtSec) / EARTH_R) * (180 / Math.PI),
      lon: lon + ((uAvg * dtSec) / (EARTH_R * cosMid)) * (180 / Math.PI)
    };
  }

  function computeSingleTrajectory(wf, startLat, startLon, anchorTIdx) {
    var numT = wf.times.length;
    var fixedP = LEVEL_PRESSURE_HPA[wf.level] || null;
    var traj = new Array(numT);
    traj[anchorTIdx] = {
      lat: startLat,
      lon: startLon,
      level: wf.level,
      pHpa: fixedP || bilerpField(wf, wf.mslp, startLat, startLon, anchorTIdx) || 1013.25,
      clipped: false
    };

    var curLat = startLat, curLon = startLon, clipped = false;
    var dtSub = 1.0 / SUBSTEPS;

    for (var t = anchorTIdx; t < numT - 1; t++) {
      if (!clipped) {
        for (var s = 0; s < SUBSTEPS; s++) {
          var nxt = stepPetterssen(wf, curLat, curLon, t + s * dtSub, dtSub);
          if (!nxt) { clipped = true; break; }
          curLat = nxt.lat; curLon = nxt.lon;
        }
      }
      traj[t + 1] = {
        lat: curLat,
        lon: curLon,
        level: wf.level,
        pHpa: fixedP || (clipped ? NaN : (bilerpField(wf, wf.mslp, curLat, curLon, t + 1) || 1013.25)),
        clipped: clipped
      };
    }

    curLat = startLat; curLon = startLon; clipped = false;
    for (var tb = anchorTIdx; tb > 0; tb--) {
      if (!clipped) {
        for (var sb = 0; sb < SUBSTEPS; sb++) {
          var nxtB = stepPetterssen(wf, curLat, curLon, tb - sb * dtSub, -dtSub);
          if (!nxtB) { clipped = true; break; }
          curLat = nxtB.lat; curLon = nxtB.lon;
        }
      }
      traj[tb - 1] = {
        lat: curLat,
        lon: curLon,
        level: wf.level,
        pHpa: fixedP || (clipped ? NaN : (bilerpField(wf, wf.mslp, curLat, curLon, tb - 1) || 1013.25)),
        clipped: clipped
      };
    }

    return traj;
  }

  // --- 8. ALONG-PARCEL METEOGRAM & THERMODYNAMIC SAMPLING API ---
  function computeThermodynamics(tC, tdC, pHpa) {
    var tK = tC + 273.15;
    var tdK = Math.min(tK, tdC + 273.15);
    var p = Math.max(100, pHpa || 1000);

    // Dry potential temperature (K)
    var theta = tK * Math.pow(1000 / p, 0.2854);

    // Bolton (1980) vapor pressure (hPa), mixing ratio (kg/kg), LCL temp (K), and Theta-E (K)
    var e = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
    var r = (0.622 * e) / Math.max(10, p - e);
    var denom = (1 / Math.max(1, tdK - 56)) + (Math.log(tK / tdK) / 800);
    var tLcl = (1 / denom) + 56;
    var thetaE = tK * Math.pow(1000 / p, 0.2854 * (1 - 0.28 * r)) *
      Math.exp(((3.376 / tLcl) - 0.00254) * (1000 * r) * (1 + 0.81 * r));

    return {
      mixingRatioGkg: r * 1000,
      thetaK: theta,
      thetaEK: thetaE
    };
  }

  /**
   * Samples all loaded fields + kinematics + thermodynamics at a single (lat, lon, tFloat).
   */
  function sampleParcelState(wf, lat, lon, tFloat, explicitPHpa) {
    if (!wf) return null;
    var u = bilerpField(wf, wf.u, lat, lon, tFloat);
    if (u === null) return null;

    var out = { lat: lat, lon: lon };
    var fieldKeys = Object.keys(wf.fields);
    for (var i = 0; i < fieldKeys.length; i++) {
      var k = fieldKeys[i];
      var meta = FIELD_METADATA[k];
      var val = bilerpField(wf, wf.fields[k], lat, lon, tFloat);
      if (val !== null && meta) {
        if (meta.clampMin !== undefined && val < meta.clampMin) val = meta.clampMin;
        if (meta.clampMax !== undefined && val > meta.clampMax) val = meta.clampMax;
      }
      out[k] = val;
    }

    out.wspdKt = Math.hypot(out.u, out.v) * 1.94384;
    out.wdirDeg = (Math.atan2(-out.u, -out.v) * 180 / Math.PI + 360) % 360;
    out.pHpa = explicitPHpa || LEVEL_PRESSURE_HPA[wf.level] || out.mslp || 1013.25;

    if (typeof out.temp === 'number' && typeof out.td === 'number') {
      var thermo = computeThermodynamics(out.temp, out.td, out.pHpa);
      out.mixingRatioGkg = thermo.mixingRatioGkg;
      out.thetaK = thermo.thetaK;
      out.thetaEK = thermo.thetaEK;
    }
    return out;
  }

  /**
   * Extracts complete time-series arrays (t = 0..numT-1) along any parcel trajectory,
   * ready to drive an interactive SVG/Canvas along-parcel meteogram & convective profile view.
   */
  function extractParcelMeteogram(wf, trajectory, anchorTIdx) {
    if (!wf || !trajectory || trajectory.length !== wf.times.length) return null;

    var numT = wf.times.length;
    var fieldKeys = Object.keys(wf.fields);
    var series = {
      wspdKt: new Float32Array(numT),
      wdirDeg: new Float32Array(numT),
      pHpa: new Float32Array(numT),
      mixingRatioGkg: new Float32Array(numT),
      thetaK: new Float32Array(numT),
      thetaEK: new Float32Array(numT)
    };

    for (var f = 0; f < fieldKeys.length; f++) {
      series[fieldKeys[f]] = new Float32Array(numT);
    }

    var latArr = new Float32Array(numT);
    var lonArr = new Float32Array(numT);
    var relHours = new Float32Array(numT);
    var clippedArr = new Uint8Array(numT);

    for (var t = 0; t < numT; t++) {
      var pt = trajectory[t];
      relHours[t] = (wf.times[t] - wf.times[anchorTIdx]) / 3600;
      latArr[t] = pt.lat;
      lonArr[t] = pt.lon;
      clippedArr[t] = pt.clipped ? 1 : 0;

      var st = pt.clipped ? null : sampleParcelState(wf, pt.lat, pt.lon, t, pt.pHpa);
      if (!st) {
        Object.keys(series).forEach(function (sk) { series[sk][t] = NaN; });
        continue;
      }

      for (var fk = 0; fk < fieldKeys.length; fk++) {
        var key = fieldKeys[fk];
        series[key][t] = st[key] !== null && st[key] !== undefined ? st[key] : NaN;
      }
      series.wspdKt[t] = st.wspdKt;
      series.wdirDeg[t] = st.wdirDeg;
      series.pHpa[t] = st.pHpa;
      series.mixingRatioGkg[t] = st.mixingRatioGkg;
      series.thetaK[t] = st.thetaK;
      series.thetaEK[t] = st.thetaEK;
    }

    return {
      modelId: wf.modelId,
      modelName: wf.modelName,
      cycleTag: wf.cycleTag,
      level: wf.level,
      hasPwat: wf.hasPwat,
      anchorTIdx: anchorTIdx,
      nowIdx: wf.nowIdx,
      times: wf.times,
      relHours: relHours,
      lat: latArr,
      lon: lonArr,
      clipped: clippedArr,
      fieldMetadata: FIELD_METADATA,
      series: series
    };
  }

  // --- 9. ARTIFACT-FREE SYNOPTIC CONTOUR UPSAMPLER ---
  function smoothSynoptic2D(src, nLat, nLon, minLat, dLat, passes) {
    var cur = src;
    for (var p = 0; p < passes; p++) {
      var nxt = new Array(nLat);
      for (var r = 0; r < nLat; r++) {
        var lat = Math.abs(minLat + r * dLat);
        var blend = lat < 22 ? 0.62 : (lat > 56 ? 0.50 : 0.34);
        var rM = r > 0 ? r - 1 : 0;
        var rP = r < nLat - 1 ? r + 1 : nLat - 1;

        var rowOut = new Float32Array(nLon);
        for (var c = 0; c < nLon; c++) {
          var cM = c > 0 ? c - 1 : 0;
          var cP = c < nLon - 1 ? c + 1 : nLon - 1;

          var kernel = (
            4.0 * cur[r][c] +
            2.0 * (cur[rM][c] + cur[rP][c] + cur[r][cM] + cur[r][cP]) +
            1.0 * (cur[rM][cM] + cur[rM][cP] + cur[rP][cM] + cur[rP][cP])
          ) / 16.0;

          rowOut[c] = (1 - blend) * cur[r][c] + blend * kernel;
        }
        nxt[r] = rowOut;
      }
      cur = nxt;
    }
    return cur;
  }

  function buildUpsampledGrid(wf, fieldArr, tIdx, subDiv) {
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var raw2D = new Array(nLat);
    for (var r = 0; r < nLat; r++) {
      var row = new Float32Array(nLon);
      for (var c = 0; c < nLon; c++) {
        row[c] = fieldArr[(r * nLon + c) * numT + tIdx];
      }
      raw2D[r] = row;
    }

    var sm = smoothSynoptic2D(raw2D, nLat, nLon, wf.minLat, wf.dLat, 2);

    var pad = new Array(nLat + 2);
    for (var pr = 0; pr < nLat; pr++) {
      var pRow = new Float32Array(nLon + 2);
      for (var pc = 0; pc < nLon; pc++) pRow[pc + 1] = sm[pr][pc];
      pRow[0] = 2 * pRow[1] - pRow[2];
      pRow[nLon + 1] = 2 * pRow[nLon] - pRow[nLon - 1];
      pad[pr + 1] = pRow;
    }
    pad[0] = new Float32Array(nLon + 2);
    pad[nLat + 1] = new Float32Array(nLon + 2);
    for (var kc = 0; kc < nLon + 2; kc++) {
      pad[0][kc] = 2 * pad[1][kc] - pad[2][kc];
      pad[nLat + 1][kc] = 2 * pad[nLat][kc] - pad[nLat - 1][kc];
    }

    var mLat = (nLat - 1) * subDiv + 1;
    var mLon = (nLon - 1) * subDiv + 1;
    var grid = new Array(mLat);
    var minV = Infinity, maxV = -Infinity;

    for (var sr = 0; sr < mLat; sr++) {
      var fy = sr / subDiv;
      var i1 = Math.min(nLat - 2, Math.floor(fy));
      var ty = fy - i1;
      var p0r = pad[i1], p1r = pad[i1 + 1], p2r = pad[i1 + 2], p3r = pad[i1 + 3];

      var outRow = new Float32Array(mLon);
      for (var sc = 0; sc < mLon; sc++) {
        var fx = sc / subDiv;
        var j1 = Math.min(nLon - 2, Math.floor(fx));
        var tx = fx - j1;

        var col0 = catmullRom(p0r[j1], p0r[j1 + 1], p0r[j1 + 2], p0r[j1 + 3], tx, true);
        var col1 = catmullRom(p1r[j1], p1r[j1 + 1], p1r[j1 + 2], p1r[j1 + 3], tx, true);
        var col2 = catmullRom(p2r[j1], p2r[j1 + 1], p2r[j1 + 2], p2r[j1 + 3], tx, true);
        var col3 = catmullRom(p3r[j1], p3r[j1 + 1], p3r[j1 + 2], p3r[j1 + 3], tx, true);

        var val = catmullRom(col0, col1, col2, col3, ty, true);
        outRow[sc] = val;
        if (val < minV) minV = val;
        if (val > maxV) maxV = val;
      }
      grid[sr] = outRow;
    }

    return { grid: grid, mLat: mLat, mLon: mLon, minV: minV, maxV: maxV, raw2D: sm };
  }

  global.TracerEngine = {
    MODEL_REGISTRY: MODEL_REGISTRY,
    MOISTURE_BASIN_PRESET: MOISTURE_BASIN_PRESET,
    FIELD_METADATA: FIELD_METADATA,
    LEVEL_PRESSURE_HPA: LEVEL_PRESSURE_HPA,
    getLoadedLevels: function () { return loadedLevels; },
    loadNaturalEarthBasemap: loadNaturalEarthBasemap,
    fetchModelDomain: fetchModelDomain,
    bilerpField: bilerpField,
    bicubicField: bicubicField,
    sampleRasterBicubic: sampleRasterBicubic,
    getWindAt: getWindAt,
    computeSingleTrajectory: computeSingleTrajectory,
    sampleParcelState: sampleParcelState,
    extractParcelMeteogram: extractParcelMeteogram,
    buildUpsampledGrid: buildUpsampledGrid
  };
})(window);
