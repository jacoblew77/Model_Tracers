/**
 * Model Tracers — Data Fetching, Basemap Caching, RK2 Trajectory Physics & Contour Engine
 * Designed for extensible multi-model support, 3D vertical motion (omega), and parcel meteograms.
 */
(function (global) {
  'use strict';

  var EARTH_R = 6371000; // meters
  var SUBSTEPS = 4;      // 15-minute Petterssen RK2 sub-steps per hour
  var BASEMAP_CACHE_NAME = 'model-tracers-ne50m-v1';
  var BASEMAP_CACHE_KEY = 'https://model-tracers.local/ne50m-v1.json';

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
      var timer = setTimeout(function () { ctrl.abort(); }, 18000);
      try {
        var res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res.status === 429 && attempt < maxRetries) {
          var waitMs = 1400 * (attempt + 1);
          if (onLog) onLog('Rate-limited (HTTP 429), retrying in ' + (waitMs / 1000).toFixed(1) + 's...');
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
        await sleep(1000 * (attempt + 1));
        attempt++;
      }
    }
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
    // Check browser CacheStorage first so reloads are instant (~10ms)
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
      return fetchJsonWithRetry(base + fname, 1, onLog).catch(function () { return null; });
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

  // --- 2. MULTI-COORDINATE MODEL DOMAIN FETCHER ---
  function safeVal(arr, t, fallback) {
    if (!arr) return fallback;
    if (arr[t] !== null && arr[t] !== undefined) return arr[t];
    if (t > 0 && arr[t - 1] !== null && arr[t - 1] !== undefined) return arr[t - 1];
    return fallback;
  }

  async function fetchModelDomain(opts, onLog) {
    var modelCfg = MODEL_REGISTRY[opts.modelId] || MODEL_REGISTRY.gfs;
    var gridN = opts.gridN || 9;
    var level = opts.level || '700hPa';
    var isSurface = (level === '10m');
    var halfSpan = (opts.span || 28) / 2;

    var minLat = Math.max(-80, Math.round((opts.centerLat - halfSpan) * 100) / 100);
    var maxLat = Math.min(80, Math.round((opts.centerLat + halfSpan) * 100) / 100);
    var minLon = Math.round((opts.centerLon - halfSpan) * 100) / 100;
    var maxLon = Math.round((opts.centerLon + halfSpan) * 100) / 100;

    var dLat = (maxLat - minLat) / (gridN - 1);
    var dLon = (maxLon - minLon) / (gridN - 1);

    var lats = [], lons = [], reqLats = [], reqLons = [];
    for (var i = 0; i < gridN; i++) lats.push(Math.round((minLat + i * dLat) * 100) / 100);
    for (var j = 0; j < gridN; j++) lons.push(Math.round((minLon + j * dLon) * 100) / 100);

    for (var r = 0; r < gridN; r++) {
      for (var c = 0; c < gridN; c++) {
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

    // Split 81 nodes into 3 clean batches of 27 coordinates
    var batchSize = 27;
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

    if (onLog) onLog('Fetching ' + modelCfg.name + ' ' + level + ' (' + reqLats.length + ' nodes in ' + urls.length + ' batches)...');
    var batchResults = await Promise.all(urls.map(function (u) {
      return fetchJsonWithRetry(u, 2, onLog);
    }));

    var flatResults = [];
    batchResults.forEach(function (res) {
      if (Array.isArray(res)) flatResults = flatResults.concat(res);
      else if (res) flatResults.push(res);
    });

    if (!flatResults.length || !flatResults[0].hourly) {
      throw new Error('Unexpected Open-Meteo payload format.');
    }

    var times = flatResults[0].hourly.time;
    var numT = times.length;
    var numPts = flatResults.length;
    var totalLen = numPts * numT;

    // Native Float32Array storage in physical units (ready for meteograms & 3D omega)
    var u = new Float32Array(totalLen);    // m/s
    var v = new Float32Array(totalLen);    // m/s
    var gh = new Float32Array(totalLen);   // dam (decameters = m / 10)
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
        var prVal = safeVal(prcps, t, 0);

        var tdVal;
        if (isSurface && tds && tds[t] !== null && tds[t] !== undefined) {
          tdVal = tds[t];
        } else {
          // Magnus-Tetens dewpoint from T (°C) and RH (%)
          var gamma = (17.625 * tVal) / (243.04 + tVal) + Math.log(rhVal / 100);
          tdVal = (243.04 * gamma) / (17.625 - gamma);
        }

        var rad = d * deg2rad;
        var pos = baseIdx + t;
        u[pos] = -s * Math.sin(rad);
        v[pos] = -s * Math.cos(rad);
        gh[pos] = zMeters * 0.1; // convert meters -> decameters (dam)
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
      minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon,
      dLat: dLat, dLon: dLon, gridN: gridN, level: level, ghLevel: ghLevel,
      times: times, nowIdx: nowIdx,
      u: u, v: v, gh: gh, mslp: mslp, temp: temp, td: td, rh: rh, prcp: prcp
    };
  }

  // --- 3. SPATIAL-TEMPORAL INTERPOLATION & PETTERSSEN (RK2) INTEGRATOR ---
  function bilerpField(wf, arr, lat, lon, tFloat) {
    if (!wf || lat < wf.minLat || lat > wf.maxLat || lon < wf.minLon || lon > wf.maxLon) return null;
    var N = wf.gridN, numT = wf.times.length;
    var fi = (lat - wf.minLat) / wf.dLat;
    var fj = (lon - wf.minLon) / wf.dLon;
    var i0 = Math.min(N - 2, Math.max(0, Math.floor(fi)));
    var j0 = Math.min(N - 2, Math.max(0, Math.floor(fj)));
    var wi = fi - i0, wj = fj - j0;

    var t0 = Math.min(numT - 2, Math.max(0, Math.floor(tFloat)));
    var wt = tFloat - t0;

    function slice(t) {
      var c00 = arr[(i0 * N + j0) * numT + t];
      var c01 = arr[(i0 * N + j0 + 1) * numT + t];
      var c10 = arr[((i0 + 1) * N + j0) * numT + t];
      var c11 = arr[((i0 + 1) * N + j0 + 1) * numT + t];
      return (1 - wi) * ((1 - wj) * c00 + wj * c01) + wi * ((1 - wj) * c10 + wj * c11);
    }
    return wt === 0 ? slice(t0) : ((1 - wt) * slice(t0) + wt * slice(t0 + 1));
  }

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

    // Forward integration from anchorTIdx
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

    // Backward integration from anchorTIdx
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

  // --- 4. BICUBIC CATMULL-ROM UPSAMPLER FOR CONTOURING ---
  function catmullRom(p0, p1, p2, p3, t) {
    var t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }

  function buildUpsampledGrid(wf, fieldArr, tIdx, subDiv) {
    var N = wf.gridN, numT = wf.times.length;
    var raw2D = [];
    for (var r = 0; r < N; r++) {
      var row = new Float32Array(N);
      for (var c = 0; c < N; c++) {
        row[c] = fieldArr[(r * N + c) * numT + tIdx];
      }
      raw2D.push(row);
    }

    var M = (N - 1) * subDiv + 1;
    var grid = new Array(M);
    var minV = Infinity, maxV = -Infinity;

    for (var sr = 0; sr < M; sr++) {
      var fy = sr / subDiv;
      var i1 = Math.min(N - 2, Math.floor(fy));
      var ty = fy - i1;
      var i0 = Math.max(0, i1 - 1), i2 = Math.min(N - 1, i1 + 1), i3 = Math.min(N - 1, i1 + 2);

      var outRow = new Float32Array(M);
      for (var sc = 0; sc < M; sc++) {
        var fx = sc / subDiv;
        var j1 = Math.min(N - 2, Math.floor(fx));
        var tx = fx - j1;
        var j0 = Math.max(0, j1 - 1), j2 = Math.min(N - 1, j1 + 1), j3 = Math.min(N - 1, j1 + 2);

        var col0 = catmullRom(raw2D[i0][j0], raw2D[i0][j1], raw2D[i0][j2], raw2D[i0][j3], tx);
        var col1 = catmullRom(raw2D[i1][j0], raw2D[i1][j1], raw2D[i1][j2], raw2D[i1][j3], tx);
        var col2 = catmullRom(raw2D[i2][j0], raw2D[i2][j1], raw2D[i2][j2], raw2D[i2][j3], tx);
        var col3 = catmullRom(raw2D[i3][j0], raw2D[i3][j1], raw2D[i3][j2], raw2D[i3][j3], tx);

        var val = catmullRom(col0, col1, col2, col3, ty);
        outRow[sc] = val;
        if (val < minV) minV = val;
        if (val > maxV) maxV = val;
      }
      grid[sr] = outRow;
    }
    return { grid: grid, M: M, minV: minV, maxV: maxV, raw2D: raw2D };
  }

  global.TracerEngine = {
    MODEL_REGISTRY: MODEL_REGISTRY,
    loadNaturalEarthBasemap: loadNaturalEarthBasemap,
    fetchModelDomain: fetchModelDomain,
    bilerpField: bilerpField,
    getWindAt: getWindAt,
    computeSingleTrajectory: computeSingleTrajectory,
    buildUpsampledGrid: buildUpsampledGrid
  };
})(window);
