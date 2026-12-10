/**
 * Model Tracers — Moisture Basin Fetcher, 429 Concurrency Queue,
 * Mercator-Aligned Monotonic Bicubic Interpolation, RK2 Trajectory Physics & Contour Engine
 */
(function (global) {
  'use strict';

  var EARTH_R = 6371000; // meters
  var SUBSTEPS = 4;      // 15-minute Petterssen RK2 sub-steps per hour
  var BASEMAP_CACHE_NAME = 'model-tracers-ne50m-v1';
  var BASEMAP_CACHE_KEY = 'https://model-tracers.local/ne50m-v1.json';

  // Fixed Pan-American / Tropics-to-Midlatitudes Moisture-Source Domain
  var MOISTURE_BASIN_PRESET = {
    minLat: -10,
    maxLat: 65,
    minLon: -165,
    maxLon: -45,
    nLat: 25, // 3.125° lat spacing
    nLon: 33, // 3.75° lon spacing (825 nodes total)
    label: 'Moisture Basin (10°S–65°N, 165°W–45°W)'
  };

  // Extensible Model Registry (ready for HRRR, NAM, ECMWF IFS, ICON, etc.)
  var MODEL_REGISTRY = {
    gfs: {
      id: 'gfs',
      name: 'NOAA GFS',
      endpoint: 'https://api.open-meteo.com/v1/gfs',
      pastDays: 7,
      forecastDays: 7
    }
  };

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function fetchJsonWithRetry(url, maxRetries, onLog) {
    var attempt = 0;
    while (attempt <= maxRetries) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 22000);
      try {
        var res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res.status === 429 && attempt < maxRetries) {
          var retryHeader = parseFloat(res.headers.get('Retry-After'));
          var baseWait = !isNaN(retryHeader) && retryHeader > 0
            ? retryHeader * 1000
            : (1500 * Math.pow(1.8, attempt));
          var jitter = Math.round(Math.random() * 450);
          var waitMs = Math.round(baseWait + jitter);
          if (onLog) onLog('HTTP 429 rate limit — backing off ' + (waitMs / 1000).toFixed(1) + 's (retry ' + (attempt + 1) + '/' + maxRetries + ')...');
          await sleep(waitMs);
          attempt++;
          continue;
        }
        if (!res.ok) {
          var txt = await res.text();
          throw new Error('HTTP ' + res.status + ': ' + txt.slice(0, 120));
        }
        return await res.json();
      } catch (err) {
        clearTimeout(timer);
        if (attempt >= maxRetries) throw err;
        await sleep(1100 * (attempt + 1));
        attempt++;
      }
    }
  }

  async function fetchBatchesControlled(urls, concurrency, staggerMs, onProgress, onLog) {
    var results = new Array(urls.length);
    var nextIdx = 0;
    var completed = 0;

    async function worker(workerId) {
      if (workerId > 0) await sleep(workerId * staggerMs);
      while (true) {
        var idx = nextIdx++;
        if (idx >= urls.length) break;
        results[idx] = await fetchJsonWithRetry(urls[idx], 4, onLog);
        completed++;
        if (onProgress) onProgress(completed, urls.length);
        if (nextIdx < urls.length) await sleep(staggerMs);
      }
    }

    var numWorkers = Math.min(concurrency, urls.length);
    var workers = [];
    for (var w = 0; w < numWorkers; w++) {
      workers.push(worker(w));
    }
    await Promise.all(workers);
    return results;
  }

  // --- 1. 1:50m NATURAL EARTH VECTOR BASEMAP LOADER & BROWSER CACHE ---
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
      prevLat = lat;
      prevLon = lon;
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
          if (onLog) onLog('Loaded 1:50m Natural Earth basemap from local browser cache.', 'log-ok');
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
      return fetchJsonWithRetry(base + fname, 2, onLog).catch(function () { return null; });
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
      } catch (e) { /* Ignore quota/privacy blocks */ }
    }

    if (onLog) onLog('1:50m Natural Earth basemap ready & cached.', 'log-ok');
    return compiled;
  }

  // --- 2. FIXED MOISTURE-BASIN MULTI-COORDINATE FETCHER ---
  function safeVal(arr, t, fallback) {
    if (!arr) return fallback;
    if (arr[t] !== null && arr[t] !== undefined) return arr[t];
    if (t > 0 && arr[t - 1] !== null && arr[t - 1] !== undefined) return arr[t - 1];
    return fallback;
  }

  async function fetchModelDomain(opts, onLog, onProgress) {
    var modelCfg = MODEL_REGISTRY[opts.modelId] || MODEL_REGISTRY.gfs;
    var level = opts.level || '700hPa';
    var isSurface = (level === '10m');

    var minLat = MOISTURE_BASIN_PRESET.minLat;
    var maxLat = MOISTURE_BASIN_PRESET.maxLat;
    var minLon = MOISTURE_BASIN_PRESET.minLon;
    var maxLon = MOISTURE_BASIN_PRESET.maxLon;
    var nLat = MOISTURE_BASIN_PRESET.nLat;
    var nLon = MOISTURE_BASIN_PRESET.nLon;
    var domainLabel = MOISTURE_BASIN_PRESET.label;

    var dLat = (maxLat - minLat) / (nLat - 1);
    var dLon = (maxLon - minLon) / (nLon - 1);

    var lats = [], lons = [], reqLats = [], reqLons = [];
    for (var i = 0; i < nLat; i++) lats.push(Math.round((minLat + i * dLat) * 100) / 100);
    for (var j = 0; j < nLon; j++) lons.push(Math.round((minLon + j * dLon) * 100) / 100);

    for (var r = 0; r < nLat; r++) {
      for (var c = 0; c < nLon; c++) {
        reqLats.push(lats[r].toFixed(2));
        reqLons.push(lons[c].toFixed(2));
      }
    }

    var spdVar = 'wind_speed_' + level;
    var dirVar = 'wind_direction_' + level;
    var ghLevel = isSurface ? '500hPa' : level;
    var ghVar = 'geopotential_height_' + ghLevel;
    var tempVar = isSurface ? 'temperature_2m' : ('temperature_' + level);
    var rhVar = isSurface ? 'relative_humidity_2m' : ('relative_humidity_' + level);

    var varList = [spdVar, dirVar, ghVar, 'pressure_msl', tempVar, rhVar, 'precipitation'];
    if (isSurface) varList.push('dew_point_2m');

    // Batch 825 nodes into 15 clean 55-point requests
    var batchSize = 55;
    var urls = [];
    for (var k = 0; k < reqLats.length; k += batchSize) {
      var bLat = reqLats.slice(k, k + batchSize).join(',');
      var bLon = reqLons.slice(k, k + batchSize).join(',');
      urls.push(
        modelCfg.endpoint + '?latitude=' + bLat + '&longitude=' + bLon +
        '&hourly=' + varList.join(',') +
        '&wind_speed_unit=ms&timeformat=unixtime' +
        '&past_days=' + modelCfg.pastDays +
        '&forecast_days=' + modelCfg.forecastDays +
        '&timezone=GMT'
      );
    }

    if (onLog) {
      onLog('Fetching ' + modelCfg.name + ' ' + level + ' — ' + domainLabel +
        ' (' + nLat + '×' + nLon + ' = ' + reqLats.length + ' pts in ' + urls.length + ' batches)...');
    }

    var batchResults = await fetchBatchesControlled(urls, 3, 135, onProgress, onLog);

    var flatResults = [];
    batchResults.forEach(function (res) {
      if (Array.isArray(res)) flatResults = flatResults.concat(res);
      else if (res) flatResults.push(res);
    });

    if (flatResults.length !== nLat * nLon || !flatResults[0].hourly) {
      throw new Error('Expected ' + (nLat * nLon) + ' nodes, received ' + flatResults.length + '.');
    }

    var times = flatResults[0].hourly.time;
    var numT = times.length;
    var numPts = flatResults.length;
    var totalLen = numPts * numT;

    var u = new Float32Array(totalLen);    // m/s
    var v = new Float32Array(totalLen);    // m/s
    var gh = new Float32Array(totalLen);   // dam (decameters)
    var mslp = new Float32Array(totalLen); // hPa
    var temp = new Float32Array(totalLen); // °C
    var td = new Float32Array(totalLen);   // °C
    var rh = new Float32Array(totalLen);   // %
    var prcp = new Float32Array(totalLen); // mm/h

    var deg2rad = Math.PI / 180;

    for (var idx = 0; idx < numPts; idx++) {
      var h = flatResults[idx].hourly;
      var spds = h[spdVar], dirs = h[dirVar], ghs = h[ghVar], mslps = h['pressure_msl'];
      var temps = h[tempVar], rhs = h[rhVar], tds = h['dew_point_2m'], prcps = h['precipitation'];
      var baseIdx = idx * numT;

      var lastS = 0, lastD = 0, lastGh = 5600, lastP = 1013.2, lastT = 10, lastRh = 50;

      for (var t = 0; t < numT; t++) {
        var s = safeVal(spds, t, lastS); lastS = s;
        var d = safeVal(dirs, t, lastD); lastD = d;
        var zMeters = safeVal(ghs, t, lastGh); lastGh = zMeters;
        var pVal = safeVal(mslps, t, lastP); lastP = pVal;
        var tVal = safeVal(temps, t, lastT); lastT = tVal;
        var rhVal = Math.max(1, Math.min(100, safeVal(rhs, t, lastRh))); lastRh = rhVal;
        var prVal = Math.max(0, safeVal(prcps, t, 0));

        var tdVal;
        if (isSurface && tds && tds[t] !== null && tds[t] !== undefined) {
          tdVal = tds[t];
        } else {
          var gamma = (17.625 * tVal) / (243.04 + tVal) + Math.log(rhVal / 100);
          tdVal = (243.04 * gamma) / (17.625 - gamma);
        }

        var rad = d * deg2rad;
        var pos = baseIdx + t;
        u[pos] = -s * Math.sin(rad);
        v[pos] = -s * Math.cos(rad);
        gh[pos] = zMeters * 0.1;
        mslp[pos] = pVal;
        temp[pos] = tVal;
        td[pos] = tdVal;
        rh[pos] = rhVal;
        prcp[pos] = prVal;
      }
    }

    var nowSec = Math.floor(Date.now() / 1000);
    var nowIdx = Math.floor(numT / 2);
    var bestDiff = Infinity;
    for (var ti = 0; ti < numT; ti++) {
      var diff = Math.abs(times[ti] - nowSec);
      if (diff < bestDiff) { bestDiff = diff; nowIdx = ti; }
    }

    return {
      modelId: modelCfg.id,
      modelName: modelCfg.name,
      domainLabel: domainLabel,
      minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon,
      dLat: dLat, dLon: dLon, nLat: nLat, nLon: nLon,
      level: level, ghLevel: ghLevel,
      times: times, nowIdx: nowIdx,
      u: u, v: v, gh: gh, mslp: mslp, temp: temp, td: td, rh: rh, prcp: prcp
    };
  }

  // --- 3. INTERPOLATION (BILINEAR FOR TRAJECTORIES, MERCATOR-EXACT BICUBIC FOR SHADING) ---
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
    if (!wf || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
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
    if (!wf || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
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

  // Scratch buffers for 2-pass separable bicubic raster resampling
  var scratchHoriz = new Float32Array(0);
  var scratchJ0 = new Int32Array(0), scratchJ1 = new Int32Array(0), scratchJ2 = new Int32Array(0), scratchJ3 = new Int32Array(0);
  var scratchWx0 = new Float32Array(0), scratchWx1 = new Float32Array(0), scratchWx2 = new Float32Array(0), scratchWx3 = new Float32Array(0);

  /**
   * Resamples fieldArr onto an outW x outH raster where longitudes span visBounds.[minLon..maxLon]
   * linearly and each pixel row py uses exact Mercator latitude rowLats[py].
   * When monotonic=true (used for precipitation & RH), overshoots/ringing halos are suppressed.
   */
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

    // Pass 1: Horizontal cubic resampling along each model latitude row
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

    // Pass 2: Vertical cubic resampling at exact Web Mercator row latitudes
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

  // --- 4. PETTERSSEN (RK2) TRAJECTORY PHYSICS (UNCHANGED) ---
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
    var traj = new Array(numT);
    traj[anchorTIdx] = { lat: startLat, lon: startLon, level: wf.level, clipped: false };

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
      traj[t + 1] = { lat: curLat, lon: curLon, level: wf.level, clipped: clipped };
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
      traj[tb - 1] = { lat: curLat, lon: curLon, level: wf.level, clipped: clipped };
    }

    return traj;
  }

  // --- 5. RECTANGULAR BICUBIC UPSAMPLER FOR MARCHING-SQUARES CONTOURS ---
  function buildUpsampledGrid(wf, fieldArr, tIdx, subDiv) {
    var nLat = wf.nLat, nLon = wf.nLon, numT = wf.times.length;
    var raw2D = [];
    for (var r = 0; r < nLat; r++) {
      var row = new Float32Array(nLon);
      for (var c = 0; c < nLon; c++) {
        row[c] = fieldArr[(r * nLon + c) * numT + tIdx];
      }
      raw2D.push(row);
    }

    var mLat = (nLat - 1) * subDiv + 1;
    var mLon = (nLon - 1) * subDiv + 1;
    var grid = new Array(mLat);
    var minV = Infinity, maxV = -Infinity;

    for (var sr = 0; sr < mLat; sr++) {
      var fy = sr / subDiv;
      var i1 = Math.min(nLat - 2, Math.floor(fy));
      var ty = fy - i1;
      var i0 = Math.max(0, i1 - 1), i2 = Math.min(nLat - 1, i1 + 1), i3 = Math.min(nLat - 1, i1 + 2);

      var outRow = new Float32Array(mLon);
      for (var sc = 0; sc < mLon; sc++) {
        var fx = sc / subDiv;
        var j1 = Math.min(nLon - 2, Math.floor(fx));
        var tx = fx - j1;
        var j0 = Math.max(0, j1 - 1), j2 = Math.min(nLon - 1, j1 + 1), j3 = Math.min(nLon - 1, j1 + 2);

        var col0 = catmullRom(raw2D[i0][j0], raw2D[i0][j1], raw2D[i0][j2], raw2D[i0][j3], tx, false);
        var col1 = catmullRom(raw2D[i1][j0], raw2D[i1][j1], raw2D[i1][j2], raw2D[i1][j3], tx, false);
        var col2 = catmullRom(raw2D[i2][j0], raw2D[i2][j1], raw2D[i2][j2], raw2D[i2][j3], tx, false);
        var col3 = catmullRom(raw2D[i3][j0], raw2D[i3][j1], raw2D[i3][j2], raw2D[i3][j3], tx, false);

        var val = catmullRom(col0, col1, col2, col3, ty, false);
        outRow[sc] = val;
        if (val < minV) minV = val;
        if (val > maxV) maxV = val;
      }
      grid[sr] = outRow;
    }
    return { grid: grid, mLat: mLat, mLon: mLon, minV: minV, maxV: maxV, raw2D: raw2D };
  }

  global.TracerEngine = {
    MODEL_REGISTRY: MODEL_REGISTRY,
    MOISTURE_BASIN_PRESET: MOISTURE_BASIN_PRESET,
    loadNaturalEarthBasemap: loadNaturalEarthBasemap,
    fetchModelDomain: fetchModelDomain,
    bilerpField: bilerpField,
    bicubicField: bicubicField,
    sampleRasterBicubic: sampleRasterBicubic,
    getWindAt: getWindAt,
    computeSingleTrajectory: computeSingleTrajectory,
    buildUpsampledGrid: buildUpsampledGrid
  };
})(window);
