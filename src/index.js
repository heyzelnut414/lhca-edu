import { getRegionCoords, haversineKm } from './coords.js';
import { SEED_REGIONS } from './seedData.js';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function nowKST() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

// --- HMAC-SHA256 Admin Token Helpers ---
async function getHmacKey(secret) {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function toBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function signAdminToken(secret, payloadObj) {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
  const key = await getHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(sig)}`;
}

async function verifyAdminToken(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const secret = env.ADMIN_PASSWORD || env.DEFAULT_ADMIN_PASSWORD || 'ax_123';
  const key = await getHmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    fromBase64Url(sigB64),
    new TextEncoder().encode(payloadB64)
  );
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64)));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// --- Open-Meteo Weather & Air Quality ---
async function fetchOpenMeteo(lat, lng) {
  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,precipitation_probability_max&timezone=Asia%2FSeoul&forecast_days=7`;
  const airUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lng}&current=pm10,pm2_5`;

  const [wRes, aRes] = await Promise.all([
    fetch(weatherUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch(airUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);

  const current = wRes?.current || {};
  const daily = wRes?.daily || {};
  const air = aRes?.current || {};

  const temp = current.temperature_2m ?? 14.5;
  const humidity = current.relative_humidity_2m ?? 58;
  const wind = current.wind_speed_10m ?? 9.2;
  const precip = current.precipitation ?? 0;
  const pm10 = air.pm10 ?? 28;
  const pm25 = air.pm2_5 ?? 15;

  // 7일 예보 기반 최적 접종일 추천 (강수량 적고 풍속 15km/h 미만, 기온 적정)
  const days = [];
  const dates = daily.time || [];
  for (let i = 0; i < dates.length; i++) {
    const pSum = daily.precipitation_sum?.[i] ?? 0;
    const pProb = daily.precipitation_probability_max?.[i] ?? 0;
    const wMax = daily.wind_speed_10m_max?.[i] ?? 10;
    const tMax = daily.temperature_2m_max?.[i] ?? 18;
    const tMin = daily.temperature_2m_min?.[i] ?? 6;
    const score = Math.max(
      0,
      Math.round(100 - pSum * 8 - pProb * 0.4 - Math.max(0, wMax - 12) * 2.5)
    );
    days.push({
      date: dates[i],
      tMax,
      tMin,
      precipSum: pSum,
      precipProb: pProb,
      windMax: wMax,
      suitabilityScore: score,
    });
  }

  const bestDay =
    days.length > 0
      ? [...days].sort((a, b) => b.suitabilityScore - a.suitabilityScore)[0]
      : null;

  return {
    current: { temp, humidity, wind, precip, pm10, pm25 },
    forecast7d: days,
    bestVaccinationDay: bestDay,
  };
}

function evaluateSpreadRisk(diseaseType, weatherCurrent, totalHeadsNearby) {
  const { wind = 10, temp = 15, humidity = 60, pm10 = 30 } = weatherCurrent;
  let score = 35;

  if (diseaseType === 'FMD') {
    // 구제역: 저온·다습·강풍·미세먼지(에어로졸 전파) 시 위험 증가
    if (wind >= 15) score += 22;
    else if (wind >= 8) score += 10;
    if (temp <= 12) score += 15;
    if (humidity >= 70) score += 12;
    if (pm10 >= 50) score += 10;
  } else {
    // 럼피스킨병(LSD): 온난·다습·약풍(흡혈곤충 활동 활발) 시 위험 증가
    if (temp >= 18) score += 25;
    else if (temp >= 12) score += 12;
    if (humidity >= 65) score += 15;
    if (wind < 12) score += 12;
  }

  if (totalHeadsNearby >= 250000) score += 15;
  else if (totalHeadsNearby >= 100000) score += 8;

  score = Math.min(98, Math.max(15, Math.round(score)));
  const level = score >= 75 ? '매우 높음' : score >= 55 ? '높음' : score >= 35 ? '보통' : '낮음';
  const color = score >= 75 ? 'critical' : score >= 55 ? 'high' : score >= 35 ? 'medium' : 'low';

  return { score, level, color };
}

// --- CSV Parser (UTF-8 / EUC-KR 자동 디코딩) ---
function decodeCsvBytes(buffer) {
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return utf8.replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('euc-kr').decode(buffer).replace(/^\uFEFF/, '');
  }
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function toInt(val) {
  if (val === undefined || val === null || val === '') return 0;
  const n = parseInt(String(val).replace(/,/g, '').trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

function normalizeSido(raw) {
  const s = (raw || '').trim();
  const map = {
    경기: '경기도',
    강원: '강원특별자치도',
    강원도: '강원특별자치도',
    충북: '충청북도',
    충남: '충청남도',
    전북: '전북특별자치도',
    전라북도: '전북특별자치도',
    전남: '전라남도',
    경북: '경상북도',
    경남: '경상남도',
    제주: '제주특별자치도',
    제주도: '제주특별자치도',
  };
  return map[s] || s;
}

async function upsertCattleRows(db, rows, sourceTag) {
  const stmt = db.prepare(`
    INSERT INTO cattle_stats (sido, sigun, hanwoo_farms, hanwoo_heads, beef_farms, beef_heads, total_farms, total_heads, base_ym, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sido, sigun) DO UPDATE SET
      hanwoo_farms = CASE WHEN excluded.hanwoo_farms > 0 OR excluded.source != 'MAFRA_BEEF' THEN excluded.hanwoo_farms ELSE cattle_stats.hanwoo_farms END,
      hanwoo_heads = CASE WHEN excluded.hanwoo_heads > 0 OR excluded.source != 'MAFRA_BEEF' THEN excluded.hanwoo_heads ELSE cattle_stats.hanwoo_heads END,
      beef_farms = CASE WHEN excluded.beef_farms > 0 OR excluded.source != 'MAFRA_HANWOO' THEN excluded.beef_farms ELSE cattle_stats.beef_farms END,
      beef_heads = CASE WHEN excluded.beef_heads > 0 OR excluded.source != 'MAFRA_HANWOO' THEN excluded.beef_heads ELSE cattle_stats.beef_heads END,
      total_farms = (CASE WHEN excluded.hanwoo_farms > 0 OR excluded.source != 'MAFRA_BEEF' THEN excluded.hanwoo_farms ELSE cattle_stats.hanwoo_farms END)
                  + (CASE WHEN excluded.beef_farms > 0 OR excluded.source != 'MAFRA_HANWOO' THEN excluded.beef_farms ELSE cattle_stats.beef_farms END),
      total_heads = (CASE WHEN excluded.hanwoo_heads > 0 OR excluded.source != 'MAFRA_BEEF' THEN excluded.hanwoo_heads ELSE cattle_stats.hanwoo_heads END)
                  + (CASE WHEN excluded.beef_heads > 0 OR excluded.source != 'MAFRA_HANWOO' THEN excluded.beef_heads ELSE cattle_stats.beef_heads END),
      base_ym = excluded.base_ym,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const ts = nowKST();
  const batch = rows.map((r) =>
    stmt.bind(
      r.sido,
      r.sigun,
      r.hanwoo_farms,
      r.hanwoo_heads,
      r.beef_farms,
      r.beef_heads,
      r.hanwoo_farms + r.beef_farms,
      r.hanwoo_heads + r.beef_heads,
      r.base_ym || '2025-12',
      sourceTag,
      ts
    )
  );

  // D1 batch chunking (max 100 per batch)
  for (let i = 0; i < batch.length; i += 80) {
    await db.batch(batch.slice(i, i + 80));
  }
}

// --- Route Handlers ---

async function handleGetRegions(url, env) {
  const sido = url.searchParams.get('sido') || '';
  const q = (url.searchParams.get('q') || '').trim();

  let sql = 'SELECT * FROM cattle_stats WHERE 1=1';
  const params = [];
  if (sido && sido !== 'ALL') {
    sql += ' AND sido = ?';
    params.push(sido);
  }
  if (q) {
    sql += ' AND (sigun LIKE ? OR sido LIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY total_heads DESC';

  const { results } = await env.DB.prepare(sql).bind(...params).all();
  const regions = results.map((r) => {
    const coords = getRegionCoords(r.sido, r.sigun);
    return { ...r, lat: coords.lat, lng: coords.lng };
  });

  const allStats = await env.DB.prepare('SELECT DISTINCT sido FROM cattle_stats ORDER BY sido').all();
  const sidos = allStats.results.map((r) => r.sido);

  const summary = regions.reduce(
    (acc, r) => {
      acc.totalRegions += 1;
      acc.totalFarms += r.total_farms;
      acc.totalHeads += r.total_heads;
      acc.hanwooHeads += r.hanwoo_heads;
      acc.beefHeads += r.beef_heads;
      return acc;
    },
    { totalRegions: 0, totalFarms: 0, totalHeads: 0, hanwooHeads: 0, beefHeads: 0 }
  );

  return json({ regions, sidos, summary });
}

async function handleCalculate(request, env) {
  const body = await request.json();
  const diseaseType = body.diseaseType === 'LSD' ? 'LSD' : 'FMD';
  const regionIds = Array.isArray(body.regionIds) ? body.regionIds.map(Number).filter(Boolean) : [];
  const outbreakFarms = Math.max(1, Math.min(500, Number(body.outbreakFarms) || 1));

  if (regionIds.length === 0) {
    return json({ error: '최소 1개 이상의 시군을 선택해주세요.' }, 400);
  }

  const { results: allRows } = await env.DB.prepare('SELECT * FROM cattle_stats').all();
  const allWithCoords = allRows.map((r) => ({ ...r, ...getRegionCoords(r.sido, r.sigun) }));
  const selected = allWithCoords.filter((r) => regionIds.includes(r.id));

  if (selected.length === 0) {
    return json({ error: '선택한 시군 데이터를 찾을 수 없습니다.' }, 404);
  }

  // 반경 40km 인접 시군 자동 탐지 (Haversine)
  const nearbyMap = new Map();
  for (const sel of selected) {
    for (const cand of allWithCoords) {
      if (regionIds.includes(cand.id)) continue;
      const dist = haversineKm(sel.lat, sel.lng, cand.lat, cand.lng);
      if (dist <= 40) {
        const prev = nearbyMap.get(cand.id);
        if (!prev || dist < prev.distanceKm) {
          nearbyMap.set(cand.id, {
            ...cand,
            distanceKm: Math.round(dist * 10) / 10,
            fromSigun: sel.sigun,
          });
        }
      }
    }
  }
  const nearbyRegions = Array.from(nearbyMap.values()).sort((a, b) => a.distanceKm - b.distanceKm);

  // 살처분·백신·방역자원 산출
  const selectedHeads = selected.reduce((s, r) => s + r.total_heads, 0);
  const selectedFarms = selected.reduce((s, r) => s + r.total_farms, 0);
  const nearbyHeads = nearbyRegions.reduce((s, r) => s + r.total_heads, 0);

  const avgHeadsPerFarm = selectedFarms > 0 ? selectedHeads / selectedFarms : 45;
  // FMD: 발생농가 + 반경 500m~3km 예방적 살처분 계수(1.6배), LSD: 양성개체 중심 선별 살처분(0.35배)
  const cullingMultiplier = diseaseType === 'FMD' ? 1.6 : 0.35;
  const culledHeads = Math.min(
    selectedHeads,
    Math.round(outbreakFarms * avgHeadsPerFarm * cullingMultiplier)
  );

  // 백신 도즈: (선택 시군 잔여 두수 + 인접 40km 방역대 두수) * 1.15(15% 예비분)
  const targetVaccinationHeads = Math.max(0, selectedHeads - culledHeads) + nearbyHeads;
  const vaccineDoses = Math.ceil(targetVaccinationHeads * 1.15);
  const dosesPerVial = diseaseType === 'FMD' ? 25 : 20;
  const vialCount = Math.ceil(vaccineDoses / dosesPerVial);

  // 방역 인력, 소독약, 추정 예산 (단위: 원)
  const personnelCount = Math.max(12, outbreakFarms * 14 + selected.length * 18 + nearbyRegions.length * 6);
  const disinfectantLiters = Math.round(outbreakFarms * 280 + selected.length * 450 + nearbyRegions.length * 120);
  const compensationCost = culledHeads * 4800000; // 두당 평균 보상금 480만원
  const vaccineCost = vaccineDoses * (diseaseType === 'FMD' ? 2400 : 3200);
  const opsCost = personnelCount * 180000 * 7 + disinfectantLiters * 6500;
  const estimatedBudgetKrw = compensationCost + vaccineCost + opsCost;

  // 대표 거점(첫 번째 선택 시군) Open-Meteo 실시간 기상/예보/대기질 조회
  const primary = selected[0];
  const weather = await fetchOpenMeteo(primary.lat, primary.lng);
  const risk = evaluateSpreadRisk(diseaseType, weather.current, selectedHeads + nearbyHeads);

  const targetNames = selected.map((r) => `${r.sido} ${r.sigun}`).join(', ');
  await env.DB.prepare(
    `INSERT INTO simulation_logs (disease_type, target_regions, outbreak_farms, culled_heads, vaccine_doses, vial_count, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      diseaseType,
      targetNames,
      outbreakFarms,
      culledHeads,
      vaccineDoses,
      vialCount,
      JSON.stringify({ nearbyCount: nearbyRegions.length, riskScore: risk.score, estimatedBudgetKrw })
    )
    .run();

  return json({
    diseaseType,
    outbreakFarms,
    selectedRegions: selected,
    nearbyRegions,
    metrics: {
      selectedHeads,
      nearbyHeads,
      culledHeads,
      vaccineDoses,
      vialCount,
      dosesPerVial,
      personnelCount,
      disinfectantLiters,
      estimatedBudgetKrw,
    },
    weather,
    risk,
  });
}

async function handleIngestCsv(request, env) {
  const formData = await request.formData();
  const file = formData.get('file');
  if (!file || typeof file === 'string') {
    return json({ error: 'CSV 파일을 선택해주세요.' }, 400);
  }

  const buffer = await file.arrayBuffer();
  const text = decodeCsvBytes(buffer);
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return json({ error: 'CSV 데이터가 비어 있거나 헤더가 없습니다.' }, 400);
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/\s+/g, ''));
  const findCol = (keywords) => headers.findIndex((h) => keywords.some((k) => h.includes(k)));

  const idxSido = findCol(['시도', '광역시도']);
  const idxSigun = findCol(['시군', '시군구']);
  const idxHanFarms = findCol(['한우농가', '한우호수']);
  const idxHanHeads = findCol(['한우두수', '한우사육두수']);
  const idxBeefFarms = findCol(['육우농가', '육우호수']);
  const idxBeefHeads = findCol(['육우두수', '육우사육두수']);
  const idxYm = findCol(['기준년월', '기준일', '년월']);

  if (idxSido === -1 || idxSigun === -1) {
    return json({ error: 'CSV 헤더에서 [시도], [시군] 컬럼을 찾을 수 없습니다.' }, 400);
  }

  const map = new Map();
  let rawRows = 0;
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 2) continue;
    rawRows++;
    const sido = normalizeSido(cols[idxSido]);
    const sigun = (cols[idxSigun] || '').trim();
    if (!sido || !sigun || sigun === '합계' || sigun === '소계') continue;

    const key = `${sido}::${sigun}`;
    const prev = map.get(key) || {
      sido,
      sigun,
      hanwoo_farms: 0,
      hanwoo_heads: 0,
      beef_farms: 0,
      beef_heads: 0,
      base_ym: idxYm >= 0 ? cols[idxYm] || '2025-12' : '2025-12',
    };
    if (idxHanFarms >= 0) prev.hanwoo_farms += toInt(cols[idxHanFarms]);
    if (idxHanHeads >= 0) prev.hanwoo_heads += toInt(cols[idxHanHeads]);
    if (idxBeefFarms >= 0) prev.beef_farms += toInt(cols[idxBeefFarms]);
    if (idxBeefHeads >= 0) prev.beef_heads += toInt(cols[idxBeefHeads]);
    map.set(key, prev);
  }

  const rows = Array.from(map.values());
  if (rows.length === 0) {
    return json({ error: '유효한 시군구 데이터 행이 없습니다.' }, 400);
  }

  await upsertCattleRows(env.DB, rows, 'CSV');
  await env.DB.prepare(
    `INSERT INTO ingestion_logs (ingest_type, source_detail, raw_rows, applied_regions, status, message)
     VALUES ('CSV', ?, ?, ?, 'SUCCESS', ?)`
  )
    .bind(file.name || 'uploaded.csv', rawRows, rows.length, `${rows.length}개 시군 CSV 적재 완료`)
    .run();

  return json({ ok: true, rawRows, appliedRegions: rows.length, fileName: file.name });
}

async function handleIngestMafra(request, env) {
  const body = await request.json();
  const apiKey = (body.apiKey || env.MAFRA_API_KEY || '').trim();
  const gridId = (body.gridId || '').trim();
  const mode = ['hanwoo', 'beef', 'both'].includes(body.mode) ? body.mode : 'both';

  if (!apiKey || !gridId) {
    return json({ error: 'MAFRA API Key와 Grid ID를 모두 입력해주세요.' }, 400);
  }

  const pageSize = 1000;
  let start = 1;
  let totalCount = null;
  const allItems = [];

  for (let page = 0; page < 10; page++) {
    const end = start + pageSize - 1;
    const apiUrl = `http://211.237.50.150:7080/openapi/${encodeURIComponent(apiKey)}/json/${encodeURIComponent(gridId)}/${start}/${end}`;
    const res = await fetch(apiUrl);
    if (!res.ok) {
      return json({ error: `MAFRA OpenAPI 응답 오류 (HTTP ${res.status})` }, 502);
    }
    const data = await res.json();
    const gridObj = data?.[gridId];
    if (!gridObj) {
      return json({ error: 'Grid ID에 해당하는 응답 구조를 찾을 수 없습니다. API Key/Grid ID를 확인하세요.' }, 400);
    }
    if (gridObj.result?.code && gridObj.result.code !== 'INFO-000') {
      return json({ error: `MAFRA API 오류: ${gridObj.result.message || gridObj.result.code}` }, 400);
    }
    totalCount = gridObj.totalCnt ?? 0;
    const rows = Array.isArray(gridObj.row) ? gridObj.row : [];
    allItems.push(...rows);
    if (allItems.length >= totalCount || rows.length < pageSize) break;
    start += pageSize;
  }

  const map = new Map();
  for (const item of allItems) {
    const sido = normalizeSido(item.CTPV_NM || item.SIDO_NM || item.SIDO || '');
    const sigun = (item.SGG_NM || item.SIGUN_NM || item.SIGUNGU || '').trim();
    if (!sido || !sigun || sigun === '합계' || sigun === '소계') continue;

    const key = `${sido}::${sigun}`;
    const prev = map.get(key) || {
      sido,
      sigun,
      hanwoo_farms: 0,
      hanwoo_heads: 0,
      beef_farms: 0,
      beef_heads: 0,
      base_ym: item.BASE_YM || item.STDR_YM || '2025-12',
    };

    const farms = toInt(item.FRMHS_CNT || item.FARM_CNT || item.HANWOO_FARM_CNT);
    const heads = toInt(item.BRD_HD_CNT || item.HEAD_CNT || item.HANWOO_HEAD_CNT);
    const kind = String(item.LSTK_KND_NM || item.SPECIES_NM || '');

    if (mode === 'hanwoo' || kind.includes('한우')) {
      prev.hanwoo_farms += farms || toInt(item.HANWOO_FARMS);
      prev.hanwoo_heads += heads || toInt(item.HANWOO_HEADS);
    } else if (mode === 'beef' || kind.includes('육우')) {
      prev.beef_farms += farms || toInt(item.BEEF_FARMS);
      prev.beef_heads += heads || toInt(item.BEEF_HEADS);
    } else {
      prev.hanwoo_farms += toInt(item.HANWOO_FARMS) || farms;
      prev.hanwoo_heads += toInt(item.HANWOO_HEADS) || heads;
      prev.beef_farms += toInt(item.BEEF_FARMS);
      prev.beef_heads += toInt(item.BEEF_HEADS);
    }
    map.set(key, prev);
  }

  const rows = Array.from(map.values());
  const sourceTag = mode === 'hanwoo' ? 'MAFRA_HANWOO' : mode === 'beef' ? 'MAFRA_BEEF' : 'MAFRA';

  if (rows.length > 0) {
    await upsertCattleRows(env.DB, rows, sourceTag);
  }

  await env.DB.prepare(
    `INSERT INTO ingestion_logs (ingest_type, source_detail, raw_rows, applied_regions, status, message)
     VALUES ('MAFRA', ?, ?, ?, ?, ?)`
  )
    .bind(
      `${gridId} (${mode})`,
      allItems.length,
      rows.length,
      rows.length > 0 ? 'SUCCESS' : 'WARNING',
      `${rows.length}개 시군 MAFRA OpenAPI 수집 완료`
    )
    .run();

  return json({ ok: true, rawRows: allItems.length, appliedRegions: rows.length, mode });
}

async function handleGeocode(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  const kakaoKey = (env.KAKAO_REST_API_KEY || '').trim();
  if (!q || !kakaoKey) return json({ found: false });
  const headers = { Authorization: `KakaoAK ${kakaoKey}` };
  // 1) 도로명/지번 주소 검색
  const aRes = await fetch(`https://dapi.kakao.com/v2/local/search/address.json?size=1&query=${encodeURIComponent(q)}`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (aRes?.documents?.[0]) {
    const d = aRes.documents[0];
    return json({ found: true, lat: Number(d.y), lng: Number(d.x), addr: d.road_address?.address_name || d.address_name });
  }
  // 2) 키워드(가장 가까운 실제 장소) 검색
  const kRes = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?size=1&query=${encodeURIComponent(q)}`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (kRes?.documents?.[0]) {
    const d = kRes.documents[0];
    return json({ found: true, lat: Number(d.y), lng: Number(d.x), addr: d.road_address_name || d.address_name, place: d.place_name });
  }
  return json({ found: false });
}

async function handleRoute(request, env) {
  const body = await request.json().catch(() => ({}));
  const pts = Array.isArray(body.points) ? body.points : [];
  if (pts.length < 2) {
    return json({ provider: 'none', distanceM: 0, durationS: 0, segments: [] });
  }

  // 1) Kakao Mobility Waypoints Directions API (when KAKAO_REST_API_KEY secret is set)
  const kakaoKey = (env.KAKAO_REST_API_KEY || '').trim();
  if (kakaoKey) {
    try {
      const origin = { x: Number(pts[0].lng), y: Number(pts[0].lat) };
      const destination = { x: Number(pts[pts.length - 1].lng), y: Number(pts[pts.length - 1].lat) };
      const waypoints = pts.slice(1, -1).map((p, i) => ({
        name: p.name || `wp${i + 1}`,
        x: Number(p.lng),
        y: Number(p.lat),
      }));
      const kRes = await fetch('https://apis-navi.kakaomobility.com/v1/waypoints/directions', {
        method: 'POST',
        headers: {
          Authorization: `KakaoAK ${kakaoKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ origin, destination, waypoints, priority: 'RECOMMEND' }),
      });
      if (kRes.ok) {
        const kData = await kRes.json();
        const route = kData?.routes?.[0];
        if (route && route.result_code === 0 && route.summary) {
          const segments = (route.sections || []).map((sec) => {
            const coords = [];
            (sec.roads || []).forEach((road) => {
              const v = road.vertexes || [];
              for (let i = 0; i < v.length - 1; i += 2) {
                coords.push([v[i + 1], v[i]]); // [lat, lng]
              }
            });
            return { coords, distanceM: sec.distance || 0, durationS: sec.duration || 0 };
          });
          return json({
            provider: 'kakao',
            distanceM: route.summary.distance || 0,
            durationS: route.summary.duration || 0,
            segments,
          });
        }
      }
    } catch {
      // Fallback to OSRM below
    }
  }

  // 2) OSRM Real-Road Driving API (free fallback, per-leg geometry via steps=true)
  const coordStr = pts.map((p) => `${Number(p.lng).toFixed(5)},${Number(p.lat).toFixed(5)}`).join(';');
  const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=false&geometries=geojson&steps=true`;
  const oRes = await fetch(osrmUrl, { headers: { 'User-Agent': 'LHCAFieldApp/1.0' } });
  if (!oRes.ok) {
    return json({ error: `경로 API 오류 (HTTP ${oRes.status})` }, 502);
  }
  const oData = await oRes.json();
  const route = oData?.routes?.[0];
  if (!route) {
    return json({ error: '도로 경로를 찾지 못했습니다.' }, 404);
  }
  const segments = (route.legs || []).map((leg) => {
    const coords = [];
    (leg.steps || []).forEach((step) => {
      const sc = step.geometry?.coordinates || [];
      sc.forEach(([lng, lat]) => coords.push([lat, lng]));
    });
    return {
      coords,
      distanceM: Math.round(leg.distance || 0),
      durationS: Math.round(leg.duration || 0),
    };
  });
  return json({
    provider: 'osrm',
    distanceM: Math.round(route.distance || 0),
    durationS: Math.round(route.duration || 0),
    segments,
  });
}

async function handleGetDisinfection(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  let sql = 'SELECT id, name, addr, hours, phone, lat, lng, updated_at FROM disinfection_facilities';
  const params = [];
  if (q) {
    sql += ' WHERE addr LIKE ? OR name LIKE ?';
    params.push(`%${q}%`, `%${q}%`);
  }
  sql += ' ORDER BY id ASC';
  const { results } = await env.DB.prepare(sql).bind(...params).all();
  const totalRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM disinfection_facilities').first();
  return new Response(
    JSON.stringify({ total: totalRow?.cnt ?? results.length, count: results.length, items: results, source: 'MAFRA_D1' }),
    { status: 200, headers: { ...JSON_HEADERS, 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
  );
}

async function handleGetNews() {
  const rssUrl =
    'https://news.google.com/rss/search?q=%EA%B5%AC%EC%A0%9C%EC%97%AD+OR+%EB%9F%BC%ED%94%BC%EC%8A%A4%ED%82%A8%EB%B3%91&hl=ko&gl=KR&ceid=KR:ko';
  try {
    const res = await fetch(rssUrl, { headers: { 'User-Agent': 'AegisFarmKR/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let match;
    while ((match = itemRegex.exec(xml)) !== null && items.length < 6) {
      const block = match[1];
      const title = (block.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>/)?.[1] ||
        block.match(/<title>(.*?)<\/title>/)?.[1] ||
        '').trim();
      const link = (block.match(/<link>(.*?)<\/link>/)?.[1] || '').trim();
      const pubDate = (block.match(/<pubDate>(.*?)<\/pubDate>/)?.[1] || '').trim();
      const source = (block.match(/<source[^>]*>(.*?)<\/source>/)?.[1] || 'Google News').trim();
      if (title && link) {
        items.push({ title, link, pubDate, source });
      }
    }
    if (items.length > 0) return json({ items, live: true });
  } catch {
    // Fallback below
  }

  return json({
    live: false,
    items: [
      {
        title: '농식품부, 구제역·럼피스킨병 일제 백신접종 및 방역 점검 강화',
        link: 'https://www.mafra.go.kr',
        pubDate: nowKST(),
        source: '농림축산식품부',
      },
      {
        title: '가축위생방역지원본부, 전국 축산농가 예찰 및 소독 지원 확대',
        link: 'https://www.lhca.or.kr',
        pubDate: nowKST(),
        source: '가축위생방역지원본부',
      },
    ],
  });
}

// --- Admin Handlers ---

async function handleAdminLogin(request, env) {
  const body = await request.json().catch(() => ({}));
  const expected = env.ADMIN_PASSWORD || env.DEFAULT_ADMIN_PASSWORD || 'ax_123';
  if (!body.password || body.password !== expected) {
    return json({ error: '관리자 비밀번호가 올바르지 않습니다.' }, 401);
  }
  const token = await signAdminToken(expected, {
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + 12 * 3600 * 1000,
  });
  return json({ token, expiresInHours: 12 });
}

async function handleAdminOverview(request, env) {
  const auth = await verifyAdminToken(request, env);
  if (!auth) return json({ error: '인증이 필요합니다.' }, 401);

  const [cattleRes, simRes, ingestRes, weatherRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM cattle_stats ORDER BY total_heads DESC').all(),
    env.DB.prepare('SELECT * FROM simulation_logs ORDER BY id DESC LIMIT 30').all(),
    env.DB.prepare('SELECT * FROM ingestion_logs ORDER BY id DESC LIMIT 30').all(),
    env.DB.prepare('SELECT * FROM weather_snapshots ORDER BY fetched_at DESC').all(),
  ]);

  return json({
    cattleStats: cattleRes.results,
    simulationLogs: simRes.results,
    ingestionLogs: ingestRes.results,
    weatherSnapshots: weatherRes.results,
  });
}

async function handleAdminReseed(request, env) {
  const auth = await verifyAdminToken(request, env);
  if (!auth) return json({ error: '인증이 필요합니다.' }, 401);

  await env.DB.prepare('DELETE FROM cattle_stats').run();
  const rows = SEED_REGIONS.map(([sido, sigun, hf, hh, bf, bh]) => ({
    sido,
    sigun,
    hanwoo_farms: hf,
    hanwoo_heads: hh,
    beef_farms: bf,
    beef_heads: bh,
    base_ym: '2025-12',
  }));
  await upsertCattleRows(env.DB, rows, 'SEED');
  await env.DB.prepare(
    `INSERT INTO ingestion_logs (ingest_type, source_detail, raw_rows, applied_regions, status, message)
     VALUES ('SEED', '관리자 초기 시드 재적재 (42개 시군)', 42, 42, 'SUCCESS', '초기 데이터 복원 완료')`
  ).run();

  return json({ ok: true, count: rows.length });
}

async function handleAdminCollectWeather(request, env) {
  const auth = await verifyAdminToken(request, env);
  if (!auth) return json({ error: '인증이 필요합니다.' }, 401);

  const { results: topRegions } = await env.DB.prepare(
    'SELECT * FROM cattle_stats ORDER BY total_heads DESC LIMIT 10'
  ).all();

  const ts = nowKST();
  const collected = [];

  await Promise.all(
    topRegions.map(async (r) => {
      const { lat, lng } = getRegionCoords(r.sido, r.sigun);
      const w = await fetchOpenMeteo(lat, lng);
      const risk = evaluateSpreadRisk('FMD', w.current, r.total_heads);
      await env.DB.prepare(
        `INSERT INTO weather_snapshots (sido, sigun, temp_c, wind_kmh, humidity, pm10, pm25, risk_level, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sido, sigun) DO UPDATE SET
           temp_c = excluded.temp_c,
           wind_kmh = excluded.wind_kmh,
           humidity = excluded.humidity,
           pm10 = excluded.pm10,
           pm25 = excluded.pm25,
           risk_level = excluded.risk_level,
           fetched_at = excluded.fetched_at`
      )
        .bind(
          r.sido,
          r.sigun,
          w.current.temp,
          w.current.wind,
          w.current.humidity,
          w.current.pm10,
          w.current.pm25,
          risk.level,
          ts
        )
        .run();
      collected.push({ sigun: r.sigun, ...w.current, riskLevel: risk.level });
    })
  );

  await env.DB.prepare(
    `INSERT INTO ingestion_logs (ingest_type, source_detail, raw_rows, applied_regions, status, message)
     VALUES ('WEATHER', 'Open-Meteo 주요 10대 거점 시군 기상·대기질 일괄 수집', ?, ?, 'SUCCESS', '기상·PM10/PM2.5 스냅샷 갱신 완료')`
  )
    .bind(topRegions.length, collected.length)
    .run();

  return json({ ok: true, count: collected.length, collected });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname === '/api/regions' && request.method === 'GET') {
        return await handleGetRegions(url, env);
      }
      if (pathname === '/api/calculate' && request.method === 'POST') {
        return await handleCalculate(request, env);
      }
      if (pathname === '/api/ingest/csv' && request.method === 'POST') {
        return await handleIngestCsv(request, env);
      }
      if (pathname === '/api/ingest/mafra' && request.method === 'POST') {
        return await handleIngestMafra(request, env);
      }
      if (pathname === '/api/geocode' && request.method === 'GET') {
        return await handleGeocode(url, env);
      }
      if (pathname === '/api/route' && request.method === 'POST') {
        return await handleRoute(request, env);
      }
      if (pathname === '/api/disinfection' && request.method === 'GET') {
        return await handleGetDisinfection(url, env);
      }
      if (pathname === '/api/news' && request.method === 'GET') {
        return await handleGetNews();
      }
      if (pathname === '/api/admin/login' && request.method === 'POST') {
        return await handleAdminLogin(request, env);
      }
      if (pathname === '/api/admin/overview' && request.method === 'GET') {
        return await handleAdminOverview(request, env);
      }
      if (pathname === '/api/admin/reseed' && request.method === 'POST') {
        return await handleAdminReseed(request, env);
      }
      if (pathname === '/api/admin/collect-weather' && request.method === 'POST') {
        return await handleAdminCollectWeather(request, env);
      }

      if (pathname === '/admin') {
        const adminUrl = new URL('/admin.html', request.url);
        return env.ASSETS.fetch(new Request(adminUrl, request));
      }
      if (pathname === '/field') {
        const fieldUrl = new URL('/field.html', request.url);
        return env.ASSETS.fetch(new Request(fieldUrl, request));
      }
      if (pathname === '/osong') {
        const osongUrl = new URL('/osong-route.html', request.url);
        return env.ASSETS.fetch(new Request(osongUrl, request));
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      return json({ error: err?.message || '서버 내부 오류가 발생했습니다.' }, 500);
    }
  },
};
