// AegisFarm KR Frontend Controller
const state = {
  allRegions: [],
  filteredRegions: [],
  selectedIds: new Set(),
  diseaseType: 'FMD',
  mapMode: 'both', // 'both' | 'heat' | 'markers'
  map: null,
  heatLayer: null,
  markerLayer: null,
  overlayLayer: null,
  charts: { sido: null, donut: null, top8: null },
};

const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');

// --- Motion & Visual Effects ---
function initEffects() {
  const spotlight = document.getElementById('spotlight');
  window.addEventListener('pointermove', (e) => {
    spotlight.style.setProperty('--mx', `${e.clientX}px`);
    spotlight.style.setProperty('--my', `${e.clientY}px`);
  });

  const hero = document.getElementById('hero');
  window.addEventListener(
    'scroll',
    () => {
      const y = Math.min(window.scrollY, 260);
      if (hero) {
        hero.style.transform = `translateY(${y * 0.14}px)`;
        hero.style.opacity = String(Math.max(0.45, 1 - y / 520));
      }
    },
    { passive: true }
  );

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08 }
  );
  document.querySelectorAll('.reveal').forEach((el) => observer.observe(el));
}

// --- Leaflet Map ---
function initMap() {
  state.map = L.map('map', { zoomControl: true }).setView([36.35, 127.85], 7);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 18,
  }).addTo(state.map);

  state.markerLayer = L.layerGroup().addTo(state.map);
  state.overlayLayer = L.layerGroup().addTo(state.map);
}

function renderMap() {
  if (!state.map) return;

  if (state.heatLayer) {
    state.map.removeLayer(state.heatLayer);
    state.heatLayer = null;
  }
  state.markerLayer.clearLayers();

  const maxHeads = Math.max(1, ...state.allRegions.map((r) => r.total_heads));
  const heatPoints = state.allRegions.map((r) => [
    r.lat,
    r.lng,
    Math.max(0.18, r.total_heads / maxHeads),
  ]);

  if (state.mapMode === 'both' || state.mapMode === 'heat') {
    state.heatLayer = L.heatLayer(heatPoints, {
      radius: 28,
      blur: 22,
      maxZoom: 10,
      gradient: { 0.2: '#34c759', 0.55: '#ff9500', 0.9: '#ff3b30' },
    }).addTo(state.map);
  }

  if (state.mapMode === 'both' || state.mapMode === 'markers') {
    state.allRegions.forEach((r) => {
      const isSelected = state.selectedIds.has(r.id);
      const marker = L.circleMarker([r.lat, r.lng], {
        radius: isSelected ? 9 : Math.max(4, Math.min(8, Math.sqrt(r.total_heads) / 42)),
        color: isSelected ? '#ff3b30' : '#0071e3',
        weight: isSelected ? 3 : 1.5,
        fillColor: isSelected ? '#ff3b30' : '#0071e3',
        fillOpacity: isSelected ? 0.85 : 0.55,
      });
      marker.bindTooltip(
        `<b>${r.sido} ${r.sigun}</b><br/>총 ${fmt(r.total_heads)}두 (한우 ${fmt(r.hanwoo_heads)} / 육우 ${fmt(r.beef_heads)})`
      );
      marker.on('click', () => toggleRegion(r.id));
      marker.addTo(state.markerLayer);
    });
  }
}

function renderSimulationOverlays(selected, nearby) {
  state.overlayLayer.clearLayers();
  selected.forEach((sel) => {
    // 3km 관리지역, 10km 보호지역
    L.circle([sel.lat, sel.lng], {
      radius: 3000,
      color: '#ff3b30',
      weight: 2,
      fillColor: '#ff3b30',
      fillOpacity: 0.16,
    }).addTo(state.overlayLayer);

    L.circle([sel.lat, sel.lng], {
      radius: 10000,
      color: '#ff9500',
      weight: 1.8,
      dashArray: '4, 4',
      fillColor: '#ff9500',
      fillOpacity: 0.08,
    }).addTo(state.overlayLayer);
  });

  // 40km 인접 시군 점선 연결
  nearby.forEach((nb) => {
    const origin = selected.find((s) => s.sigun === nb.fromSigun) || selected[0];
    if (!origin) return;
    L.polyline(
      [
        [origin.lat, origin.lng],
        [nb.lat, nb.lng],
      ],
      { color: '#0071e3', weight: 1.8, dashArray: '6, 8', opacity: 0.78 }
    ).addTo(state.overlayLayer);

    L.circleMarker([nb.lat, nb.lng], {
      radius: 6,
      color: '#0071e3',
      fillColor: '#ffffff',
      fillOpacity: 0.9,
      weight: 2,
    })
      .bindTooltip(`인접 ${nb.sigun} (${nb.distanceKm}km) · ${fmt(nb.total_heads)}두`)
      .addTo(state.overlayLayer);
  });

  if (selected.length > 0) {
    const bounds = L.latLngBounds([
      ...selected.map((s) => [s.lat, s.lng]),
      ...nearby.map((n) => [n.lat, n.lng]),
    ]);
    state.map.fitBounds(bounds.pad(0.25), { maxZoom: 10 });
  }
}

// --- Data Loading & Region Selection ---
async function loadRegions() {
  const sido = document.getElementById('filter-sido').value;
  const q = document.getElementById('filter-search').value.trim();
  const params = new URLSearchParams();
  if (sido && sido !== 'ALL') params.set('sido', sido);
  if (q) params.set('q', q);

  const res = await fetch(`/api/regions?${params.toString()}`);
  const data = await res.json();

  if (sido === 'ALL' && !q) {
    state.allRegions = data.regions;
    populateSidoSelect(data.sidos);
    renderKPIs(data.summary);
    renderBICharts(data.regions);
  }
  state.filteredRegions = data.regions;
  renderRegionList();
  renderMap();
}

function populateSidoSelect(sidos) {
  const sel = document.getElementById('filter-sido');
  const current = sel.value;
  sel.innerHTML = '<option value="ALL">전체 시도</option>';
  sidos.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    sel.appendChild(opt);
  });
  if (sidos.includes(current)) sel.value = current;
}

function renderKPIs(summary) {
  document.getElementById('kpi-regions').textContent = `${fmt(summary.totalRegions)}개 시군`;
  document.getElementById('kpi-farms').textContent = `${fmt(summary.totalFarms)}호`;
  document.getElementById('kpi-heads').textContent = `${fmt(summary.totalHeads)}두`;
  document.getElementById('kpi-species-sub').textContent = `한우 ${fmt(summary.hanwooHeads)} / 육우 ${fmt(summary.beefHeads)}`;
}

function toggleRegion(id) {
  if (state.selectedIds.has(id)) state.selectedIds.delete(id);
  else state.selectedIds.add(id);
  renderSelectedChips();
  renderRegionList();
  renderMap();
}

function renderSelectedChips() {
  const bar = document.getElementById('selected-chips');
  if (state.selectedIds.size === 0) {
    bar.innerHTML = '<span class="region-meta">시군을 클릭해 선택하세요 (복수 선택 가능)</span>';
    return;
  }
  bar.innerHTML = '';
  state.selectedIds.forEach((id) => {
    const r = state.allRegions.find((x) => x.id === id);
    if (!r) return;
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${r.sigun} <button type="button" aria-label="제거">×</button>`;
    chip.querySelector('button').onclick = () => toggleRegion(id);
    bar.appendChild(chip);
  });
}

function renderRegionList() {
  const list = document.getElementById('region-list');
  if (state.filteredRegions.length === 0) {
    list.innerHTML = '<div style="padding:16px; text-align:center;" class="region-meta">검색 결과가 없습니다.</div>';
    return;
  }
  list.innerHTML = '';
  state.filteredRegions.forEach((r) => {
    const item = document.createElement('div');
    item.className = `region-item${state.selectedIds.has(r.id) ? ' selected' : ''}`;
    item.innerHTML = `
      <div>
        <div>${r.sido} <strong>${r.sigun}</strong></div>
        <div class="region-meta">${fmt(r.total_farms)}농가 · 한우 ${fmt(r.hanwoo_heads)} · 육우 ${fmt(r.beef_heads)}</div>
      </div>
      <div style="font-weight:700; color:var(--accent-blue);">${fmt(r.total_heads)}두</div>
    `;
    item.onclick = () => toggleRegion(r.id);
    list.appendChild(item);
  });
}

// --- Simulation Calculation ---
async function runCalculate() {
  if (state.selectedIds.size === 0) {
    alert('먼저 시군을 1개 이상 선택하거나 상단 시나리오 프리셋을 눌러주세요.');
    return;
  }
  const btn = document.getElementById('btn-calculate');
  btn.disabled = true;
  btn.textContent = '⏳ 기상·방역대 분석 중...';

  try {
    const outbreakFarms = Number(document.getElementById('outbreak-farms').value) || 1;
    const res = await fetch('/api/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diseaseType: state.diseaseType,
        regionIds: Array.from(state.selectedIds),
        outbreakFarms,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '계산 실패');

    renderResults(data);
    renderSimulationOverlays(data.selectedRegions, data.nearbyRegions);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 살처분 · 백신 · 기상위험도 계산하기';
  }
}

function renderResults(data) {
  const panel = document.getElementById('results-panel');
  panel.style.display = 'block';

  const diseaseLabel = data.diseaseType === 'FMD' ? '구제역(FMD)' : '럼피스킨병(LSD)';
  const names = data.selectedRegions.map((r) => r.sigun).join(', ');
  document.getElementById('result-title').textContent = `📊 ${diseaseLabel} 방역 산출 결과 — ${names}`;

  const riskBadge = document.getElementById('risk-badge');
  riskBadge.className = `risk-pill risk-${data.risk.color}`;
  riskBadge.textContent = `전파 위험도: ${data.risk.level} (${data.risk.score}점)`;

  const m = data.metrics;
  document.getElementById('res-culled').textContent = `${fmt(m.culledHeads)}두`;
  document.getElementById('res-culled-sub').textContent = `발생 ${data.outbreakFarms}호 기준 예방·선별 살처분`;

  document.getElementById('res-doses').textContent = `${fmt(m.vaccineDoses)} 도즈`;
  document.getElementById('res-vials').textContent = `${fmt(m.vialCount)} 바이알 (${m.dosesPerVial}두분/병)`;

  document.getElementById('res-personnel').textContent = `${fmt(m.personnelCount)}명`;
  document.getElementById('res-disinfectant').textContent = `소독약 ${fmt(m.disinfectantLiters)} L 소요`;

  const eok = (m.estimatedBudgetKrw / 100000000).toFixed(1);
  document.getElementById('res-budget').textContent = `${eok}억 원`;
  document.getElementById('res-nearby-sub').textContent = `선택 ${fmt(m.selectedHeads)}두 + 인접 ${fmt(m.nearbyHeads)}두`;

  // Weather & 7-day forecast
  const wc = data.weather.current;
  document.getElementById('weather-current').innerHTML = `
    기온 <strong>${wc.temp}°C</strong> · 습도 <strong>${wc.humidity}%</strong> · 풍속 <strong>${wc.wind} km/h</strong><br/>
    대기질 PM10 <strong>${wc.pm10} ㎍/㎥</strong> · PM2.5 <strong>${wc.pm25} ㎍/㎥</strong>
  `;

  const best = data.weather.bestVaccinationDay;
  document.getElementById('best-day-banner').textContent = best
    ? `✅ 최적 백신 접종 추천일: ${best.date} (적합도 ${best.suitabilityScore}점 · 강수확률 ${best.precipProb}%)`
    : '';

  const strip = document.getElementById('forecast-strip');
  strip.innerHTML = '';
  (data.weather.forecast7d || []).forEach((d) => {
    const isBest = best && d.date === best.date;
    const div = document.createElement('div');
    div.className = `forecast-day${isBest ? ' best' : ''}`;
    div.innerHTML = `
      <div style="font-weight:700;">${d.date.slice(5)}</div>
      <div>${Math.round(d.tMin)}~${Math.round(d.tMax)}°</div>
      <div style="color:var(--text-secondary);">☔${d.precipProb}%</div>
      <div style="color:${isBest ? 'var(--accent-blue)' : 'var(--text-secondary)'}; font-weight:600;">${d.suitabilityScore}점</div>
    `;
    strip.appendChild(div);
  });

  // Nearby 40km list
  const nbList = document.getElementById('nearby-list');
  if (data.nearbyRegions.length === 0) {
    nbList.innerHTML = '<div class="region-meta">반경 40km 내 등록된 인접 시군이 없습니다.</div>';
  } else {
    nbList.innerHTML = data.nearbyRegions
      .map(
        (nb) => `
      <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid rgba(0,0,0,0.05);">
        <span><strong>${nb.sido} ${nb.sigun}</strong> <span class="region-meta">(${nb.fromSigun}에서 ${nb.distanceKm}km)</span></span>
        <span style="font-weight:600;">${fmt(nb.total_heads)}두</span>
      </div>`
      )
      .join('');
  }

  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// --- BI Charts ---
function renderBICharts(regions) {
  const sidoMap = new Map();
  let totalHan = 0;
  let totalBeef = 0;

  regions.forEach((r) => {
    totalHan += r.hanwoo_heads;
    totalBeef += r.beef_heads;
    const cur = sidoMap.get(r.sido) || { han: 0, beef: 0 };
    cur.han += r.hanwoo_heads;
    cur.beef += r.beef_heads;
    sidoMap.set(r.sido, cur);
  });

  const sidoEntries = Array.from(sidoMap.entries()).sort(
    (a, b) => b[1].han + b[1].beef - (a[1].han + a[1].beef)
  );

  Object.values(state.charts).forEach((c) => c && c.destroy());

  state.charts.sido = new Chart(document.getElementById('chart-sido-stack'), {
    type: 'bar',
    data: {
      labels: sidoEntries.map(([s]) => s.replace('특별자치도', '').replace('청', '').replace('상', '').replace('라', '')),
      datasets: [
        { label: '한우', data: sidoEntries.map(([, v]) => v.han), backgroundColor: '#0071e3', borderRadius: 4 },
        { label: '육우', data: sidoEntries.map(([, v]) => v.beef), backgroundColor: '#5ac8fa', borderRadius: 4 },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { stacked: true }, y: { stacked: true } },
      plugins: { legend: { position: 'bottom' } },
    },
  });

  state.charts.donut = new Chart(document.getElementById('chart-species-donut'), {
    type: 'doughnut',
    data: {
      labels: ['한우', '육우'],
      datasets: [
        {
          data: [totalHan, totalBeef],
          backgroundColor: ['#0071e3', '#34c759'],
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '64%',
      plugins: { legend: { position: 'bottom' } },
    },
  });

  const top8 = [...regions].sort((a, b) => b.total_heads - a.total_heads).slice(0, 8);
  state.charts.top8 = new Chart(document.getElementById('chart-top8-bar'), {
    type: 'bar',
    data: {
      labels: top8.map((r) => r.sigun),
      datasets: [
        {
          label: '총 사육두수',
          data: top8.map((r) => r.total_heads),
          backgroundColor: '#1d1d1f',
          borderRadius: 6,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
    },
  });
}

// --- Live News ---
async function loadNews() {
  const grid = document.getElementById('news-grid');
  try {
    const res = await fetch('/api/news');
    const data = await res.json();
    document.getElementById('news-source-tag').textContent = data.live ? 'Google News 실시간' : '방역 기관 안내';
    grid.innerHTML = data.items
      .map(
        (n) => `
      <a class="news-card" href="${n.link}" target="_blank" rel="noopener noreferrer">
        <div class="news-title">${n.title}</div>
        <div class="news-meta">${n.source} · ${String(n.pubDate).slice(0, 16)}</div>
      </a>`
      )
      .join('');
  } catch {
    grid.innerHTML = '<div class="region-meta">뉴스 피드를 불러오지 못했습니다.</div>';
  }
}

// --- Presets & Geolocation ---
function applyPreset(key) {
  state.selectedIds.clear();
  const findByName = (name) => state.allRegions.find((r) => r.sigun.includes(name));
  const setDisease = (d) => {
    state.diseaseType = d;
    document.querySelectorAll('#disease-toggle button').forEach((b) => {
      b.classList.toggle('active', b.dataset.disease === d);
    });
  };

  if (key === 'anseong') {
    setDisease('FMD');
    document.getElementById('outbreak-farms').value = 4;
    const r = findByName('안성');
    if (r) state.selectedIds.add(r.id);
  } else if (key === 'hongseong') {
    setDisease('LSD');
    document.getElementById('outbreak-farms').value = 3;
    const r = findByName('홍성');
    if (r) state.selectedIds.add(r.id);
  } else if (key === 'gyeongbuk') {
    setDisease('FMD');
    document.getElementById('outbreak-farms').value = 6;
    ['상주', '안동'].forEach((n) => {
      const r = findByName(n);
      if (r) state.selectedIds.add(r.id);
    });
  } else if (key === 'jeonbuk') {
    setDisease('LSD');
    document.getElementById('outbreak-farms').value = 5;
    ['정읍', '김제'].forEach((n) => {
      const r = findByName(n);
      if (r) state.selectedIds.add(r.id);
    });
  }

  renderSelectedChips();
  renderRegionList();
  renderMap();
  runCalculate();
}

function checkMyLocation() {
  if (!navigator.geolocation) {
    alert('이 브라우저는 위치 정보(Geolocation)를 지원하지 않습니다.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      let nearest = null;
      let minDist = Infinity;
      state.allRegions.forEach((r) => {
        const d = Math.hypot(r.lat - latitude, r.lng - longitude);
        if (d < minDist) {
          minDist = d;
          nearest = r;
        }
      });
      if (nearest) {
        state.selectedIds.clear();
        state.selectedIds.add(nearest.id);
        renderSelectedChips();
        renderRegionList();
        renderMap();
        runCalculate();
      }
    },
    () => alert('위치 권한이 거부되었거나 좌표를 확인할 수 없습니다.')
  );
}

// --- Ingest Modal ---
function initModal() {
  const modal = document.getElementById('ingest-modal');
  document.getElementById('btn-open-ingest').onclick = () => modal.classList.add('open');
  document.getElementById('btn-close-ingest').onclick = () => modal.classList.remove('open');
  modal.onclick = (e) => {
    if (e.target === modal) modal.classList.remove('open');
  };

  document.getElementById('btn-upload-csv').onclick = async () => {
    const fileInput = document.getElementById('csv-file');
    const status = document.getElementById('csv-status');
    if (!fileInput.files[0]) {
      status.textContent = '❌ CSV 파일을 선택하세요.';
      return;
    }
    status.textContent = '⏳ CSV 디코딩 및 D1 적재 중...';
    const fd = new FormData();
    fd.append('file', fileInput.files[0]);
    const res = await fetch('/api/ingest/csv', { method: 'POST', body: fd });
    const data = await res.json();
    if (res.ok) {
      status.textContent = `✅ ${data.appliedRegions}개 시군 데이터 적재 완료!`;
      await loadRegions();
    } else {
      status.textContent = `❌ ${data.error}`;
    }
  };

  document.getElementById('btn-fetch-mafra').onclick = async () => {
    const status = document.getElementById('mafra-status');
    status.textContent = '⏳ MAFRA OpenAPI 수집 중...';
    const res = await fetch('/api/ingest/mafra', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: document.getElementById('mafra-key').value.trim(),
        gridId: document.getElementById('mafra-grid').value.trim(),
        mode: document.getElementById('mafra-mode').value,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      status.textContent = `✅ 원본 ${data.rawRows}행 → ${data.appliedRegions}개 시군 D1 반영 완료!`;
      await loadRegions();
    } else {
      status.textContent = `❌ ${data.error}`;
    }
  };
}

// --- Bootstrap ---
document.addEventListener('DOMContentLoaded', async () => {
  initEffects();
  initMap();
  initModal();

  document.querySelectorAll('#disease-toggle button').forEach((btn) => {
    btn.onclick = () => {
      state.diseaseType = btn.dataset.disease;
      document.querySelectorAll('#disease-toggle button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    };
  });

  document.querySelectorAll('#map-layer-toggle button').forEach((btn) => {
    btn.onclick = () => {
      state.mapMode = btn.dataset.mode;
      document.querySelectorAll('#map-layer-toggle button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderMap();
    };
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.onclick = () => applyPreset(btn.dataset.preset);
  });

  document.getElementById('filter-sido').onchange = loadRegions;
  document.getElementById('filter-search').oninput = loadRegions;
  document.getElementById('btn-clear-selection').onclick = () => {
    state.selectedIds.clear();
    state.overlayLayer.clearLayers();
    renderSelectedChips();
    renderRegionList();
    renderMap();
  };
  document.getElementById('btn-calculate').onclick = runCalculate;
  document.getElementById('btn-geo').onclick = checkMyLocation;

  await Promise.all([loadRegions(), loadNews()]);
});
