/**
 * Model Tracers — 3D Multi-Level Atmospheric Column Loader, Kinematic Continuity Omega,
 * Sub-Grid Convective Updraft Parameterization, Meteogram Extractor & Synoptic Contour Engine
 */
(function (global) {
  'use strict';

  var EARTH_R = 6371000; // meters
  var SUBSTEPS = 4;      // 15-minute Petterssen RK2 sub-steps per hour
  var BASEMAP_CACHE_NAME = 'model-tracers-ne50m-v1';
  var BASEMAP_CACHE_KEY = 'https://model-tracers.local/ne50m-v1.json';
  var DOMAIN_CACHE_NAME = 'model-tracers-domain-v4';
  var MAX_CLIENT_RETRY_WAIT_MS = 4800;

  var ALL_LEVELS = ['10m', '850hPa', '700hPa', '500hPa', '250hPa'];

  var MOISTURE_BASIN_PRESET = {
    minLat: -10,
    maxLat: 65,
    minLon: -165,
    maxLon: -45,
    nLat: 21,
    nLon: 29,
    liveFallbackNLat: 13,
    liveFallbackNLon: 17,
    label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
  };

  var LEVEL_PRESSURE_HPA = {
    '10m': 1000,
    '850hPa': 850,
    '700hPa': 700,
    '500hPa': 500,
    '250hPa': 250
  };

  var STANDARD_Z_DAM = {
    1000: 11,
    850: 146,
    700: 301,
    500: 557,
    250: 1036
  };

  var FIELD_METADATA = {
    u:     { key: 'u',     label: 'Zonal Wind',          unit: 'm/s',   scope: 'level',  monotonic: false },
    v:     { key: 'v',     label: 'Meridional Wind',     unit: 'm/s',   scope: 'level',  monotonic: false },
    gh:    { key: 'gh',    label: 'Geopotential Height', unit: 'dam',   scope: 'level',  monotonic: false },
    temp:  { key: 'temp',  label: 'Temperature',         unit: '°C',    scope: 'level',  monotonic: false },
    td:    { key: 'td',    label: 'Dewpoint',            unit: '°C',    scope: 'level',  monotonic: false },
    rh:    { key: 'rh',    label: 'Relative Humidity',   unit: '%',     scope: 'level',  monotonic: true, clampMin: 0, clampMax: 100 },
    omega: { key: 'omega', label: 'Vertical Velocity',   unit: 'Pa/s',  scope: 'level',  monotonic: false },
    mslp:  { key: 'mslp',  label: 'Mean Sea Level Pres', unit: 'hPa',   scope: 'column', monotonic: false },
    prcp:  { key: 'prcp',  label: 'Precipitation Rate',  unit: 'mm/hr', scope: 'column', monotonic: true, clampMin: 0 },
    pwat:  { key: 'pwat',  label: 'Precipitable Water',  unit: 'mm',    scope: 'column', monotonic: true, clampMin: 0 },
    cape:  { key: 'cape',  label: 'CAPE',                unit: 'J/kg',  scope: 'column', monotonic: true, clampMin: 0 }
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

  var loadedLevels = {};
  var loadedColumns = {}; // key: modelId + '_' + cycleTag -> 3D column bundle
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
    var coreKeys = ['u', 'v', 'gh', 'mslp', 'temp', 'td', 'rh', 'prcp', 'pwat', 'cape', 'omega'];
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

  // --- 1. KINEMATIC CONTINUITY + O'BRIEN MASS-BALANCED OMEGA (Pa/s) ---
  /**
   * Computes synoptic 3D vertical pressure velocity omega (dp/dt in Pa/s) across all 5 levels
   * by integrating spherical horizontal wind divergence d(omega)/dp = -div(V) downward from tropopause
   * to surface with O'Brien (1970) quadratic mass-balance boundary correction (omega_sfc = 0, omega_150 = 0),
   * plus terrain/baroclinic surface pressure tendency.
   */
  function synthesizeColumnOmega(col) {
    var lvls = col.levels; // ordered bottom-up: ['10m', '850hPa', '700hPa', '500hPa', '250hPa']
    var pPa = [100000, 85000, 70000, 50000, 25000];
    var K = lvls.length;
    var ref = col.byLevel['700hPa'] || col.byLevel[lvls[0]];
    var nLat = ref.nLat, nLon = ref.nLon, numT = ref.times.length;
    var totalLen = nLat * nLon * numT;

    var dyMeters = ref.dLat * (Math.PI / 180) * EARTH_R;
    var deg2rad = Math.PI / 180;

    var omegas = [];
    for (var k = 0; k < K; k++) {
      omegas.push(new Float32Array(totalLen));
    }

    var divCol = new Float32Array(K);
    var rawW = new Float32Array(K);

    for (var r = 0; r < nLat; r++) {
      var latRad = (ref.minLat + r * ref.dLat) * deg2rad;
      var cosLat = Math.max(0.18, Math.cos(latRad));
      var tanLat = Math.sin(latRad) / cosLat;
      var dxMeters = ref.dLon * deg2rad * EARTH_R * cosLat;

      var rM = r > 0 ? r - 1 : 0;
      var rP = r < nLat - 1 ? r + 1 : nLat - 1;
      var invDy = 1 / ((rP - rM) * dyMeters || dyMeters);

      for (var c = 0; c < nLon; c++) {
        var cM = c > 0 ? c - 1 : 0;
        var cP = c < nLon - 1 ? c + 1 : nLon - 1;
        var invDx = 1 / ((cP - cM) * dxMeters || dxMeters);

        var idxCenter = (r * nLon + c) * numT;
        var idxW = (r * nLon + cM) * numT;
        var idxE = (r * nLon + cP) * numT;
        var idxS = (rM * nLon + c) * numT;
        var idxN = (rP * nLon + c) * numT;

        for (var t = 0; t < numT; t++) {
          for (var m = 0; m < K; m++) {
            var ds = col.byLevel[lvls[m]];
            var uArr = ds.fields.u, vArr = ds.fields.v;
            var dudx = (uArr[idxE + t] - uArr[idxW + t]) * invDx;
            var dvdy = (vArr[idxN + t] - vArr[idxS + t]) * invDy;
            var metric = (vArr[idxCenter + t] * tanLat) / EARTH_R;
            divCol[m] = dudx + dvdy - metric;
          }

          // Integrate upward from surface (k=0, p=1000 hPa, omega=0) to top (k=4, p=250 hPa)
          rawW[0] = 0;
          for (var k2 = 1; k2 < K; k2++) {
            var dp = pPa[k2] - pPa[k2 - 1]; // negative (e.g. -15000 Pa)
            var avgDiv = 0.5 * (divCol[k2] + divCol[k2 - 1]);
            // Continuity: d(omega)/dp = -div  =>  omega[k] = omega[k-1] - avgDiv * dp
            rawW[k2] = rawW[k2 - 1] - avgDiv * dp;
          }

          // O'Brien mass-balance correction assuming tropopause (~175 hPa) omega -> 0
          var pSurf = pPa[0], pTop = 17500;
          var topResidual = rawW[K - 1];
          var denom = (pSurf - pTop) * (pSurf - pTop);

          for (var k3 = 0; k3 < K; k3++) {
            var weight = ((pSurf - pPa[k3]) * (pSurf - pPa[k3])) / denom;
            var wCorr = rawW[k3] - topResidual * weight;
            // Clamp synoptic omega to realistic synoptic/meso-alpha range [-2.5, +2.5] Pa/s
            if (wCorr < -2.5) wCorr = -2.5;
            else if (wCorr > 2.5) wCorr = 2.5;
            omegas[k3][idxCenter + t] = wCorr;
          }
        }
      }
    }

    for (var kf = 0; kf < K; kf++) {
      var dObj = col.byLevel[lvls[kf]];
      dObj.omega = omegas[kf];
      dObj.fields.omega = omegas[kf];
    }
    col.has3DOmega = true;
  }

  // --- 2. MTR2 STATIC BINARY DECODER & FULL 3D COLUMN LOADER ---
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

  // Synthesize physical 10m/surface geopotential height (dam) from MSLP and 850hPa thickness
  function synthesizeSurfaceHeightDam(mslpArr, temp2mArr) {
    var n = mslpArr.length;
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var tK = (temp2mArr ? temp2mArr[i] : 15) + 273.15;
      // Hypsometric height of 1000 hPa surface above sea level in decameters (dam = m / 10)
      var zMeters = ((287.05 * tK) / 9.80665) * Math.log(Math.max(920, mslpArr[i]) / 1000.0);
      out[i] = Math.max(0, zMeters * 0.1);
    }
    return out;
  }

  async function tryLoadStaticPagesColumn(modelCfg, activeLevel, bustHttpCache, onLog) {
    if (!modelCfg.staticDataDir) return null;
    var q = bustHttpCache ? ('?t=' + Date.now()) : '';
    try {
      var manRes = await fetch(modelCfg.staticDataDir + '/manifest.json' + q, {
        cache: bustHttpCache ? 'no-cache' : 'default'
      });
      if (!manRes.ok) return null;
      var manifest = await manRes.json();
      if (!manifest || manifest.format !== 'MTR2' || !manifest.levelFiles) return null;

      var colKey = modelCfg.id + '_' + manifest.cycleTag;
      if (!bustHttpCache && loadedColumns[colKey] && loadedColumns[colKey].byLevel[activeLevel]) {
        return loadedColumns[colKey].byLevel[activeLevel];
      }

      var availLvls = ALL_LEVELS.filter(function (l) { return Boolean(manifest.levelFiles[l]); });
      if (!availLvls.length) return null;

      var sfcPromise = fetch(modelCfg.staticDataDir + '/' + manifest.surfaceFile + q).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      });

      var lvlPromises = availLvls.map(function (lvl) {
        return fetch(modelCfg.staticDataDir + '/' + manifest.levelFiles[lvl] + q).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        });
      });

      var allBufs = await Promise.all([sfcPromise].concat(lvlPromises));
      var sfcDecoded = unpackMtr2Buffer(allBufs[0]);
      var hasPwat = sfcDecoded.meta.hasPwat !== false && Boolean(sfcDecoded.fields.pwat);
      var hasCape = Boolean(sfcDecoded.fields.cape);
      var totalLen = sfcDecoded.fields.mslp.length;
      var capeArr = hasCape ? sfcDecoded.fields.cape : new Float32Array(totalLen);

      var byLevel = {};
      for (var i = 0; i < availLvls.length; i++) {
        var lvlName = availLvls[i];
        var dec = unpackMtr2Buffer(allBufs[i + 1]);
        var m = dec.meta;

        // Keep 500hPa height for 10m synoptic map contours, while storing true 10m height in zPhysDam
        var zPhysDam = (lvlName === '10m')
          ? synthesizeSurfaceHeightDam(sfcDecoded.fields.mslp, dec.fields.temp)
          : dec.fields.gh;

        var combinedFields = Object.assign({}, dec.fields, {
          mslp: sfcDecoded.fields.mslp,
          prcp: sfcDecoded.fields.prcp,
          pwat: sfcDecoded.fields.pwat || new Float32Array(totalLen),
          cape: capeArr
        });

        byLevel[lvlName] = attachUnifiedFields({
          modelId: m.modelId || modelCfg.id,
          modelName: m.modelName || modelCfg.name,
          cycleTag: manifest.cycleTag,
          sourceType: 'pages-cache',
          fromCache: true,
          domainLabel: m.domainLabel || MOISTURE_BASIN_PRESET.label,
          minLat: m.minLat, maxLat: m.maxLat, minLon: m.minLon, maxLon: m.maxLon,
          dLat: m.dLat, dLon: m.dLon, nLat: m.nLat, nLon: m.nLon,
          level: lvlName,
          ghLevel: m.ghLevel || (lvlName === '10m' ? '500hPa' : lvlName),
          zPhysDam: zPhysDam,
          hasPwat: hasPwat,
          hasCape: hasCape,
          times: m.times,
          fields: combinedFields
        });
      }

      // If CAPE wasn't in an older snapshot, estimate convective instability from 850->500hPa Theta-E lapse
      if (!hasCape && byLevel['850hPa'] && byLevel['500hPa']) {
        var t850 = byLevel['850hPa'].fields.temp, td850 = byLevel['850hPa'].fields.td;
        var t500 = byLevel['500hPa'].fields.temp;
        for (var cIdx = 0; cIdx < totalLen; cIdx++) {
          var lapse = (t850[cIdx] - t500[cIdx]) - 23.0; // excess lapse over moist neutral
          var moist = Math.max(0, td850[cIdx] - 4.0);
          capeArr[cIdx] = (lapse > 0 && moist > 0) ? Math.min(3500, lapse * moist * 26) : 0;
        }
      }

      var colBundle = {
        modelId: modelCfg.id,
        cycleTag: manifest.cycleTag,
        levels: availLvls,
        byLevel: byLevel
      };
      synthesizeColumnOmega(colBundle);

      Object.keys(byLevel).forEach(function (k) {
        byLevel[k].column3D = colBundle;
      });
      loadedColumns[colKey] = colBundle;

      if (onLog) {
        onLog('Loaded 3D 5-level Pages column (Run ' + manifest.cycleTag + ', ' +
          manifest.nLat + '×' + manifest.nLon + ') + kinematic omega in <300ms.', 'log-ok');
      }
      return byLevel[activeLevel] || byLevel[availLvls[0]];
    } catch (e) {
      return null;
    }
  }

  // --- 3. CAPPED NON-STALLING LIVE FALLBACK ---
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
          if ((!isNaN(retryHeader) && retryHeader > 8) || attempt >= maxRetries) {
            var quotaErr = new Error(
              'Open-Meteo rate limit active on this IP. Run the GitHub Actions GFS Cache workflow for static 3D loading.'
            );
            quotaErr.status = 429;
            quotaErr.isRateLimit = true;
            throw quotaErr;
          }
          var waitMs = Math.min(MAX_CLIENT_RETRY_WAIT_MS, 2200 * (attempt + 1));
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
    if (out.length < (closePoly ? 6 : 4)) return null;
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
      } catch (e) { /* ignore */ }
    }

    if (onLog) onLog('Downloading 1:50m Natural Earth vector geography...');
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
      } catch (e) { /* ignore */ }
    }
    return compiled;
  }

  // --- 5. MODEL DOMAIN & 3D COLUMN FETCHER ---
  function safeVal(arr, t, fallback) {
    if (!arr) return fallback;
    if (arr[t] !== null && arr[t] !== undefined && !isNaN(arr[t])) return arr[t];
    if (t > 0 && arr[t - 1] !== null && arr[t - 1] !== undefined) return arr[t - 1];
    return fallback;
  }

  async function fetchModelDomain(opts, onLog, onProgress) {
    var modelCfg = MODEL_REGISTRY[opts.modelId] || MODEL_REGISTRY.gfs;
    var level = opts.level || '700hPa';
    var forceRefresh = !!opts.forceRefresh;

    // Tier 1: Full 5-Level 3D Static Pages Snapshot
    var pagesColLevel = await tryLoadStaticPagesColumn(modelCfg, level, forceRefresh, onLog);
    if (pagesColLevel) return pagesColLevel;

    // Tier 2: Lightweight Live 3D Column Fallback (13x17 = 221 nodes -> <250 weight!)
    var latestCycleTag = await resolveLatestModelCycle(modelCfg);
    var colKey = modelCfg.id + '_' + latestCycleTag + '_live';
    if (!forceRefresh && loadedColumns[colKey] && loadedColumns[colKey].byLevel[level]) {
      return loadedColumns[colKey].byLevel[level];
    }

    var minLat = MOISTURE_BASIN_PRESET.minLat, maxLat = MOISTURE_BASIN_PRESET.maxLat;
    var minLon = MOISTURE_BASIN_PRESET.minLon, maxLon = MOISTURE_BASIN_PRESET.maxLon;
    var nLat = MOISTURE_BASIN_PRESET.liveFallbackNLat;
    var nLon = MOISTURE_BASIN_PRESET.liveFallbackNLon;
    var dLat = (maxLat - minLat) / (nLat - 1);
    var dLon = (maxLon - minLon) / (nLon - 1);

    if (onLog) {
      onLog('Static ./data/ snapshot not found — running lightweight 3D live fallback (' +
        nLat + '×' + nLon + ' = ' + (nLat * nLon) + ' pts)...');
    }

    var reqLats = [], reqLons = [];
    for (var r = 0; r < nLat; r++) {
      var latStr = (minLat + r * dLat).toFixed(2);
      for (var c = 0; c < nLon; c++) {
        reqLats.push(latStr);
        reqLons.push((minLon + c * dLon).toFixed(2));
      }
    }

    var varList = [
      'pressure_msl', 'precipitation', 'total_column_integrated_water_vapour', 'cape',
      'wind_speed_10m', 'wind_direction_10m', 'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
      'wind_speed_850hPa', 'wind_direction_850hPa', 'geopotential_height_850hPa', 'temperature_850hPa', 'relative_humidity_850hPa',
      'wind_speed_700hPa', 'wind_direction_700hPa', 'geopotential_height_700hPa', 'temperature_700hPa', 'relative_humidity_700hPa',
      'wind_speed_500hPa', 'wind_direction_500hPa', 'geopotential_height_500hPa', 'temperature_500hPa', 'relative_humidity_500hPa',
      'wind_speed_250hPa', 'wind_direction_250hPa', 'geopotential_height_250hPa', 'temperature_250hPa', 'relative_humidity_250hPa'
    ];

    var batchSize = 56;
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

    var batchResults = await fetchSequentialBatches(urls, 500, onProgress, onLog);
    var flatResults = [];
    batchResults.forEach(function (res) {
      if (Array.isArray(res)) flatResults = flatResults.concat(res);
      else if (res) flatResults.push(res);
    });

    var times = flatResults[0].hourly.time;
    var numT = times.length;
    var numPts = flatResults.length;
    var totalLen = numPts * numT;
    var deg2rad = Math.PI / 180;

    var mslp = new Float32Array(totalLen);
    var prcp = new Float32Array(totalLen);
    var pwat = new Float32Array(totalLen);
    var cape = new Float32Array(totalLen);
    var hasPwat = Boolean(flatResults[0].hourly.total_column_integrated_water_vapour);
    var hasCape = Boolean(flatResults[0].hourly.cape);

    for (var idx = 0; idx < numPts; idx++) {
      var hs = flatResults[idx].hourly;
      var b0 = idx * numT;
      var lp = 1013.2, lpw = 20, lc = 0;
      for (var t = 0; t < numT; t++) {
        lp = safeVal(hs.pressure_msl, t, lp);
        lpw = hasPwat ? Math.max(0, safeVal(hs.total_column_integrated_water_vapour, t, lpw)) : 0;
        lc = hasCape ? Math.max(0, safeVal(hs.cape, t, lc)) : 0;
        mslp[b0 + t] = lp;
        prcp[b0 + t] = Math.max(0, safeVal(hs.precipitation, t, 0));
        pwat[b0 + t] = lpw;
        cape[b0 + t] = lc;
      }
    }

    var byLevel = {};
    for (var li = 0; li < ALL_LEVELS.length; li++) {
      var lv = ALL_LEVELS[li];
      var isSfc = (lv === '10m');
      var ghLv = isSfc ? '500hPa' : lv;
      var u = new Float32Array(totalLen), v = new Float32Array(totalLen);
      var gh = new Float32Array(totalLen), temp = new Float32Array(totalLen);
      var td = new Float32Array(totalLen), rh = new Float32Array(totalLen);

      for (var pIdx = 0; pIdx < numPts; pIdx++) {
        var h = flatResults[pIdx].hourly;
        var base = pIdx * numT;
        var ls = 0, ld = 0, lz = 5600, lt = 10, lrh = 50;
        for (var ti = 0; ti < numT; ti++) {
          ls = safeVal(h['wind_speed_' + lv], ti, ls);
          ld = safeVal(h['wind_direction_' + lv], ti, ld);
          lz = safeVal(h['geopotential_height_' + ghLv], ti, lz);
          lt = safeVal(h[isSfc ? 'temperature_2m' : ('temperature_' + lv)], ti, lt);
          lrh = Math.max(1, Math.min(100, safeVal(h[isSfc ? 'relative_humidity_2m' : ('relative_humidity_' + lv)], ti, lrh)));

          var tdC;
          if (isSfc && h.dew_point_2m && h.dew_point_2m[ti] !== null && h.dew_point_2m[ti] !== undefined) {
            tdC = h.dew_point_2m[ti];
          } else {
            var gm = (17.625 * lt) / (243.04 + lt) + Math.log(lrh / 100);
            tdC = (243.04 * gm) / (17.625 - gm);
          }
          var rad = ld * deg2rad;
          var pos = base + ti;
          u[pos] = -ls * Math.sin(rad);
          v[pos] = -ls * Math.cos(rad);
          gh[pos] = lz * 0.1;
          temp[pos] = lt;
          td[pos] = tdC;
          rh[pos] = lrh;
        }
      }

      byLevel[lv] = attachUnifiedFields({
        modelId: modelCfg.id,
        modelName: modelCfg.name,
        cycleTag: latestCycleTag,
        sourceType: 'live-fallback',
        fromCache: false,
        domainLabel: MOISTURE_BASIN_PRESET.label,
        minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon,
        dLat: dLat, dLon: dLon, nLat: nLat, nLon: nLon,
        level: lv, ghLevel: ghLv,
        zPhysDam: isSfc ? synthesizeSurfaceHeightDam(mslp, temp) : gh,
        hasPwat: hasPwat, hasCape: hasCape,
        times: times,
        fields: { u: u, v: v, gh: gh, mslp: mslp, temp: temp, td: td, rh: rh, prcp: prcp, pwat: pwat, cape: cape }
      });
    }

    var colBundle = { modelId: modelCfg.id, cycleTag: latestCycleTag, levels: ALL_LEVELS, byLevel: byLevel };
    synthesizeColumnOmega(colBundle);
    Object.keys(byLevel).forEach(function (k) { byLevel[k].column3D = colBundle; });
    loadedColumns[colKey] = colBundle;

    return byLevel[level];
  }

  // --- 6. 2D & 3D LOG-PRESSURE INTERPOLATION ---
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

  // Interpolates any 3D state (u, v, omega, temp, td, rh, zKm) linearly in ln(p) across the 5 GFS levels
  var LOG_P_ANCHORS = [
    Math.log(1000),
    Math.log(850),
    Math.log(700),
    Math.log(500),
    Math.log(250)
  ];

  function sample3DColumnAt(wf, lat, lon, pHpa, tFloat) {
    var col = wf.column3D;
    if (!col || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) {
      var u2 = bilerpField(wf, wf.u, lat, lon, tFloat);
      if (u2 === null) return null;
      var v2 = bilerpField(wf, wf.v, lat, lon, tFloat);
      var pFixed = pHpa || LEVEL_PRESSURE_HPA[wf.level] || 700;
      return {
        u: u2, v: v2, omega: 0,
        temp: bilerpField(wf, wf.temp, lat, lon, tFloat) || 0,
        td: bilerpField(wf, wf.td, lat, lon, tFloat) || 0,
        rh: bilerpField(wf, wf.rh, lat, lon, tFloat) || 50,
        zKm: (STANDARD_Z_DAM[pFixed] || 300) * 0.01,
        mslp: bilerpField(wf, wf.mslp, lat, lon, tFloat) || 1013.25,
        prcp: bilerpField(wf, wf.prcp, lat, lon, tFloat) || 0,
        pwat: bilerpField(wf, wf.pwat, lat, lon, tFloat) || 0,
        cape: (wf.fields.cape ? bilerpField(wf, wf.fields.cape, lat, lon, tFloat) : 0) || 0
      };
    }

    var sfcDs = col.byLevel['10m'] || wf;
    var mslp = bilerpField(sfcDs, sfcDs.fields.mslp, lat, lon, tFloat);
    if (mslp === null) return null;

    var pSurf = Math.max(955, mslp - 6);
    var pClamped = Math.max(210, Math.min(pSurf, pHpa));
    var lnP = Math.log(pClamped);

    // Bracket lnP between dynamic surface pressure ln(pSurf) and upper levels [850, 700, 500, 250]
    var dynLogP0 = Math.log(Math.max(870, pSurf));
    var k0 = 0, k1 = 1, w = 0;

    if (lnP >= dynLogP0) {
      k0 = 0; k1 = 0; w = 0;
    } else if (lnP <= LOG_P_ANCHORS[4]) {
      k0 = 3; k1 = 4;
      // Gentle extrapolation above 250 hPa up to 210 hPa
      w = Math.min(1.25, (LOG_P_ANCHORS[3] - lnP) / (LOG_P_ANCHORS[3] - LOG_P_ANCHORS[4]));
    } else {
      for (var m = 0; m < 4; m++) {
        var lpBot = (m === 0) ? dynLogP0 : LOG_P_ANCHORS[m];
        var lpTop = LOG_P_ANCHORS[m + 1];
        if (lnP <= lpBot && lnP >= lpTop) {
          k0 = m; k1 = m + 1;
          w = (lpBot - lnP) / ((lpBot - lpTop) || 1e-6);
          break;
        }
      }
    }

    var ds0 = col.byLevel[ALL_LEVELS[k0]];
    var ds1 = col.byLevel[ALL_LEVELS[k1]];

    function lerp3(fieldKey, useZPhys) {
      var a0 = useZPhys ? ds0.zPhysDam : ds0.fields[fieldKey];
      var v0 = bilerpField(ds0, a0, lat, lon, tFloat);
      if (k0 === k1 || w === 0) return v0;
      var a1 = useZPhys ? ds1.zPhysDam : ds1.fields[fieldKey];
      var v1 = bilerpField(ds1, a1, lat, lon, tFloat);
      return (1 - w) * v0 + w * v1;
    }

    var zDam = lerp3('gh', true);
    if (pClamped < 250) {
      // Standard atmosphere scale-height extension above 250 hPa (~6.8 km scale height)
      zDam += 680 * Math.log(250 / pClamped);
    }

    return {
      u: lerp3('u', false),
      v: lerp3('v', false),
      omega: lerp3('omega', false),
      temp: lerp3('temp', false),
      td: lerp3('td', false),
      rh: Math.max(1, Math.min(100, lerp3('rh', false))),
      zKm: Math.max(0.01, zDam * 0.01),
      pSurf: pSurf,
      mslp: mslp,
      prcp: Math.max(0, bilerpField(sfcDs, sfcDs.fields.prcp, lat, lon, tFloat) || 0),
      pwat: Math.max(0, bilerpField(sfcDs, sfcDs.fields.pwat, lat, lon, tFloat) || 0),
      cape: Math.max(0, (sfcDs.fields.cape ? bilerpField(sfcDs, sfcDs.fields.cape, lat, lon, tFloat) : 0) || 0)
    };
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

  // --- 7. 3D PETTERSSEN (RK2) TRAJECTORY + SUB-GRID CONVECTION PARAMETERIZATION ---
  function getWindAt(wf, lat, lon, tFloat) {
    var u = bilerpField(wf, wf.u, lat, lon, tFloat);
    if (u === null) return null;
    var v = bilerpField(wf, wf.v, lat, lon, tFloat);
    return { u: u, v: v };
  }

  /**
   * Sub-grid moist convective updraft parameterization (Betts-Miller / Kain-Fritsch style):
   * Triggers for forward trajectories when a boundary-layer / lower-mid-tropospheric parcel (p > 310 hPa)
   * enters active convective precipitation (prcp >= 0.35 mm/hr), positive CAPE (>= 140 J/kg), and moist air (RH >= 70%),
   * or continues an active buoyant updraft tube up to equilibrium anvil outflow (~255–310 hPa).
   */
  function evaluateConvectiveOmega(st, pHpa, inUpdraftTube) {
    var cape = st.cape || 0;
    var prcp = st.prcp || 0;
    var rh = st.rh || 50;

    // Equilibrium anvil outflow level scales with CAPE (stronger CAPE -> higher tropopause anvil ~245 hPa)
    var eqP = Math.max(240, 340 - Math.min(100, Math.sqrt(cape) * 1.8));
    if (pHpa <= eqP + 10) {
      return { omegaConv: 0, active: false };
    }

    var triggerInit = (pHpa >= 560) && (cape >= 140) && (prcp >= 0.35) && (rh >= 70);
    var sustainTube = inUpdraftTube && (pHpa > eqP) && (cape >= 80 || prcp >= 0.20);

    if (!triggerInit && !sustainTube) {
      return { omegaConv: 0, active: false };
    }

    // Parabolic mid-tropospheric updraft profile peaking around 550–600 hPa, tapering smoothly into anvil eqP
    var normVert = Math.sin(Math.PI * Math.max(0.08, Math.min(0.95, (pHpa - eqP) / (980 - eqP))));
    var capeFactor = Math.min(1.0, Math.sqrt(Math.max(100, cape)) / 42); // 1.0 around ~1750 J/kg
    var prcpFactor = Math.min(1.35, 0.55 + 0.22 * Math.sqrt(prcp));

    // Upward omega in Pa/s (-5.5 to -16.5 Pa/s => ~180 to 550 hPa/hr deep moist convective ascent)
    var omegaConv = -(4.8 + 11.5 * capeFactor) * prcpFactor * normVert;
    return { omegaConv: omegaConv, active: true };
  }

  function stepPetterssen3D(wf, lat, lon, pHpa, tFloat, dtHours, opts, inUpdraftTube) {
    var dtSec = dtHours * 3600;
    var enable3D = opts.enable3D !== false;
    var enableConv = Boolean(opts.enableConvection) && (dtHours > 0) && enable3D;

    var s1 = sample3DColumnAt(wf, lat, lon, pHpa, tFloat);
    if (!s1) return null;

    var conv1 = enableConv ? evaluateConvectiveOmega(s1, pHpa, inUpdraftTube) : { omegaConv: 0, active: false };
    var omega1 = enable3D ? (s1.omega + conv1.omegaConv) : 0;

    var cos1 = Math.max(0.05, Math.cos(lat * Math.PI / 180));
    var latPred = lat + ((s1.v * dtSec) / EARTH_R) * (180 / Math.PI);
    var lonPred = lon + ((s1.u * dtSec) / (EARTH_R * cos1)) * (180 / Math.PI);
    var pPred = enable3D
      ? Math.max(215, Math.min(s1.pSurf || 1005, pHpa + (omega1 * dtSec) * 0.01))
      : pHpa;

    var s2 = sample3DColumnAt(wf, latPred, lonPred, pPred, tFloat + dtHours);
    if (!s2) return null;

    var conv2 = enableConv ? evaluateConvectiveOmega(s2, pPred, conv1.active) : { omegaConv: 0, active: false };
    var omega2 = enable3D ? (s2.omega + conv2.omegaConv) : 0;

    var uAvg = 0.5 * (s1.u + s2.u);
    var vAvg = 0.5 * (s1.v + s2.v);
    var omegaAvg = 0.5 * (omega1 + omega2);
    var cosMid = Math.max(0.05, Math.cos(0.5 * (lat + latPred) * Math.PI / 180));

    var nextP = enable3D
      ? Math.max(215, Math.min(s2.pSurf || 1005, pHpa + (omegaAvg * dtSec) * 0.01))
      : pHpa;

    return {
      lat: lat + ((vAvg * dtSec) / EARTH_R) * (180 / Math.PI),
      lon: lon + ((uAvg * dtSec) / (EARTH_R * cosMid)) * (180 / Math.PI),
      pHpa: nextP,
      omegaPaS: omegaAvg,
      convActive: conv1.active || conv2.active
    };
  }

  function computeSingleTrajectory(wf, startLat, startLon, anchorTIdx, physOpts) {
    var opts = physOpts || { enable3D: true, enableConvection: false };
    var numT = wf.times.length;

    var sInit = sample3DColumnAt(wf, startLat, startLon, LEVEL_PRESSURE_HPA[wf.level] || 700, anchorTIdx);
    var initP = (wf.level === '10m')
      ? Math.max(960, (sInit ? sInit.pSurf : 1000))
      : (LEVEL_PRESSURE_HPA[wf.level] || 700);

    var traj = new Array(numT);
    traj[anchorTIdx] = {
      lat: startLat,
      lon: startLon,
      level: wf.level,
      pHpa: initP,
      zKm: sInit ? sInit.zKm : 3.0,
      omegaPaS: sInit ? sInit.omega : 0,
      convecting: false,
      clipped: false
    };

    var curLat = startLat, curLon = startLon, curP = initP, clipped = false, updraftTube = false;
    var dtSub = 1.0 / SUBSTEPS;

    // Forward integration (t > anchorTIdx)
    for (var t = anchorTIdx; t < numT - 1; t++) {
      var hrConv = false, lastOmega = 0;
      if (!clipped) {
        for (var s = 0; s < SUBSTEPS; s++) {
          var nxt = stepPetterssen3D(wf, curLat, curLon, curP, t + s * dtSub, dtSub, opts, updraftTube);
          if (!nxt) { clipped = true; break; }
          curLat = nxt.lat; curLon = nxt.lon; curP = nxt.pHpa;
          updraftTube = nxt.convActive;
          if (nxt.convActive) hrConv = true;
          lastOmega = nxt.omegaPaS;
        }
      }
      var stF = clipped ? null : sample3DColumnAt(wf, curLat, curLon, curP, t + 1);
      traj[t + 1] = {
        lat: curLat, lon: curLon, level: wf.level,
        pHpa: curP,
        zKm: stF ? stF.zKm : traj[t].zKm,
        omegaPaS: lastOmega,
        convecting: hrConv,
        clipped: clipped
      };
    }

    // Backward integration (t < anchorTIdx; sub-grid convection is irreversible, so backward traces synoptic 3D inflow)
    curLat = startLat; curLon = startLon; curP = initP; clipped = false;
    var backOpts = { enable3D: opts.enable3D !== false, enableConvection: false };
    for (var tb = anchorTIdx; tb > 0; tb--) {
      var lastOmegaB = 0;
      if (!clipped) {
        for (var sb = 0; sb < SUBSTEPS; sb++) {
          var nxtB = stepPetterssen3D(wf, curLat, curLon, curP, tb - sb * dtSub, -dtSub, backOpts, false);
          if (!nxtB) { clipped = true; break; }
          curLat = nxtB.lat; curLon = nxtB.lon; curP = nxtB.pHpa;
          lastOmegaB = nxtB.omegaPaS;
        }
      }
      var stB = clipped ? null : sample3DColumnAt(wf, curLat, curLon, curP, tb - 1);
      traj[tb - 1] = {
        lat: curLat, lon: curLon, level: wf.level,
        pHpa: curP,
        zKm: stB ? stB.zKm : traj[tb].zKm,
        omegaPaS: lastOmegaB,
        convecting: false,
        clipped: clipped
      };
    }

    return traj;
  }

  // --- 8. 3D ALONG-PARCEL METEOGRAM & GREAT-CIRCLE KINEMATICS EXTRACTOR ---
  function haversineKm(lat1, lon1, lat2, lon2) {
    var d2r = Math.PI / 180;
    var dLat = (lat2 - lat1) * d2r;
    var dLon = (lon2 - lon1) * d2r;
    var a = Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
            Math.cos(lat1 * d2r) * Math.cos(lat2 * d2r) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
    return 2 * 6371.0 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function computeThermodynamics(tC, tdC, pHpa) {
    var tK = tC + 273.15;
    var tdK = Math.min(tK, tdC + 273.15);
    var p = Math.max(100, pHpa || 1000);
    var theta = tK * Math.pow(1000 / p, 0.2854);

    var e = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
    var r = (0.622 * e) / Math.max(10, p - e);
    var denom = (1 / Math.max(1, tdK - 56)) + (Math.log(tK / tdK) / 800);
    var tLcl = (1 / denom) + 56;
    var thetaE = tK * Math.pow(1000 / p, 0.2854 * (1 - 0.28 * r)) *
      Math.exp(((3.376 / tLcl) - 0.00254) * (1000 * r) * (1 + 0.81 * r));

    return { mixingRatioGkg: r * 1000, thetaK: theta, thetaEK: thetaE };
  }

  function extractParcelMeteogram(wf, trajectory, anchorTIdx, baselineNoConvTraj) {
    if (!wf || !trajectory || trajectory.length !== wf.times.length) return null;

    var numT = wf.times.length;
    var series = {
      pHpa: new Float32Array(numT),
      pSurfHpa: new Float32Array(numT),
      zKm: new Float32Array(numT),
      pNoConvHpa: baselineNoConvTraj ? new Float32Array(numT) : null,
      omegaPaS: new Float32Array(numT),
      temp: new Float32Array(numT),
      td: new Float32Array(numT),
      rh: new Float32Array(numT),
      wspdKt: new Float32Array(numT),
      wdirDeg: new Float32Array(numT),
      distFromSeedKm: new Float32Array(numT),
      prcp: new Float32Array(numT),
      pwat: new Float32Array(numT),
      cape: new Float32Array(numT),
      thetaEK: new Float32Array(numT),
      mixingRatioGkg: new Float32Array(numT)
    };

    var latArr = new Float32Array(numT);
    var lonArr = new Float32Array(numT);
    var relHours = new Float32Array(numT);
    var clippedArr = new Uint8Array(numT);
    var convArr = new Uint8Array(numT);

    for (var t = 0; t < numT; t++) {
      var pt = trajectory[t];
      relHours[t] = (wf.times[t] - wf.times[anchorTIdx]) / 3600;
      latArr[t] = pt.lat;
      lonArr[t] = pt.lon;
      clippedArr[t] = pt.clipped ? 1 : 0;
      convArr[t] = pt.convecting ? 1 : 0;

      if (baselineNoConvTraj && series.pNoConvHpa) {
        series.pNoConvHpa[t] = baselineNoConvTraj[t].clipped ? NaN : baselineNoConvTraj[t].pHpa;
      }

      if (pt.clipped) {
        Object.keys(series).forEach(function (sk) {
          if (series[sk] && sk !== 'pNoConvHpa') series[sk][t] = NaN;
        });
        continue;
      }

      var st = sample3DColumnAt(wf, pt.lat, pt.lon, pt.pHpa, t);
      if (!st) {
        Object.keys(series).forEach(function (sk) {
          if (series[sk] && sk !== 'pNoConvHpa') series[sk][t] = NaN;
        });
        continue;
      }

      series.pHpa[t] = pt.pHpa;
      series.pSurfHpa[t] = st.pSurf || 1005;
      series.zKm[t] = st.zKm;
      series.omegaPaS[t] = pt.omegaPaS || st.omega || 0;
      series.temp[t] = st.temp;
      series.td[t] = st.td;
      series.rh[t] = st.rh;
      series.wspdKt[t] = Math.hypot(st.u, st.v) * 1.94384;
      series.wdirDeg[t] = (Math.atan2(-st.u, -st.v) * 180 / Math.PI + 360) % 360;
      series.prcp[t] = st.prcp;
      series.pwat[t] = st.pwat;
      series.cape[t] = st.cape;

      var thermo = computeThermodynamics(st.temp, st.td, pt.pHpa);
      series.thetaEK[t] = thermo.thetaEK;
      series.mixingRatioGkg[t] = thermo.mixingRatioGkg;
    }

    // Cumulative path distance (km) integrated outward from Seed t0
    series.distFromSeedKm[anchorTIdx] = 0;
    for (var tf = anchorTIdx + 1; tf < numT; tf++) {
      if (clippedArr[tf]) { series.distFromSeedKm[tf] = NaN; continue; }
      series.distFromSeedKm[tf] = series.distFromSeedKm[tf - 1] +
        haversineKm(latArr[tf - 1], lonArr[tf - 1], latArr[tf], lonArr[tf]);
    }
    for (var tb = anchorTIdx - 1; tb >= 0; tb--) {
      if (clippedArr[tb]) { series.distFromSeedKm[tb] = NaN; continue; }
      series.distFromSeedKm[tb] = series.distFromSeedKm[tb + 1] +
        haversineKm(latArr[tb + 1], lonArr[tb + 1], latArr[tb], lonArr[tb]);
    }

    return {
      modelId: wf.modelId,
      modelName: wf.modelName,
      cycleTag: wf.cycleTag,
      seedLevel: wf.level,
      anchorTIdx: anchorTIdx,
      nowIdx: wf.nowIdx,
      times: wf.times,
      relHours: relHours,
      lat: latArr,
      lon: lonArr,
      clipped: clippedArr,
      convecting: convArr,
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
        var blend = lat < 22 ? 0.65 : (lat > 56 ? 0.50 : 0.34);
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
    loadNaturalEarthBasemap: loadNaturalEarthBasemap,
    fetchModelDomain: fetchModelDomain,
    bilerpField: bilerpField,
    bicubicField: bicubicField,
    sample3DColumnAt: sample3DColumnAt,
    sampleRasterBicubic: sampleRasterBicubic,
    getWindAt: getWindAt,
    computeSingleTrajectory: computeSingleTrajectory,
    extractParcelMeteogram: extractParcelMeteogram,
    buildUpsampledGrid: buildUpsampledGrid
  };
})(window);
