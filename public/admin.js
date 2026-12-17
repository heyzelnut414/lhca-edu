// AegisFarm KR Admin Controller
const TOKEN_KEY = 'aegisfarm_admin_token';
const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');

function getToken() {
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

function setToken(t) {
  if (t) sessionStorage.setItem(TOKEN_KEY, t);
  else sessionStorage.removeItem(TOKEN_KEY);
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}), Authorization: `Bearer ${getToken()}` };
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    setToken('');
    showLock();
    throw new Error('인증이 만료되었습니다. 다시 로그인해주세요.');
  }
  return res;
}

function showLock() {
  document.getElementById('lock-screen').style.display = 'flex';
  document.getElementById('admin-dashboard').style.display = 'none';
  document.getElementById('btn-logout').style.display = 'none';
}

function showDashboard() {
  document.getElementById('lock-screen').style.display = 'none';
  document.getElementById('admin-dashboard').style.display = 'block';
  document.getElementById('btn-logout').style.display = 'inline-flex';
}

async function loadOverview() {
  const res = await apiFetch('/api/admin/overview');
  const data = await res.json();

  document.getElementById('admin-summary-line').textContent =
    `시군 DB ${data.cattleStats.length}건 · 수집 이력 ${data.ingestionLogs.length}건 · 시뮬레이션 ${data.simulationLogs.length}건 · 기상 스냅샷 ${data.weatherSnapshots.length}건`;

  document.getElementById('tab-ingest').innerHTML = `
    <table>
      <thead><tr><th>ID</th><th>유형</th><th>출처 상세</th><th>원본행</th><th>반영시군</th><th>상태</th><th>메시지</th><th>일시</th></tr></thead>
      <tbody>
        ${data.ingestionLogs
          .map(
            (r) => `<tr>
          <td>${r.id}</td><td><strong>${r.ingest_type}</strong></td><td>${r.source_detail}</td>
          <td>${fmt(r.raw_rows)}</td><td>${fmt(r.applied_regions)}</td><td>${r.status}</td>
          <td>${r.message || ''}</td><td>${r.created_at}</td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>`;

  document.getElementById('tab-sim').innerHTML = `
    <table>
      <thead><tr><th>ID</th><th>질병</th><th>대상 시군</th><th>발생농가</th><th>살처분</th><th>백신 도즈</th><th>바이알</th><th>일시</th></tr></thead>
      <tbody>
        ${data.simulationLogs
          .map(
            (r) => `<tr>
          <td>${r.id}</td><td><strong>${r.disease_type}</strong></td><td>${r.target_regions}</td>
          <td>${fmt(r.outbreak_farms)}호</td><td>${fmt(r.culled_heads)}두</td>
          <td>${fmt(r.vaccine_doses)}</td><td>${fmt(r.vial_count)}</td><td>${r.created_at}</td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>`;

  document.getElementById('tab-weather').innerHTML = data.weatherSnapshots.length
    ? `<table>
      <thead><tr><th>시도</th><th>시군</th><th>기온(°C)</th><th>풍속(km/h)</th><th>습도(%)</th><th>PM10</th><th>PM2.5</th><th>위험도</th><th>수집시각</th></tr></thead>
      <tbody>
        ${data.weatherSnapshots
          .map(
            (w) => `<tr>
          <td>${w.sido}</td><td><strong>${w.sigun}</strong></td><td>${w.temp_c}</td>
          <td>${w.wind_kmh}</td><td>${w.humidity}</td><td>${w.pm10}</td><td>${w.pm25}</td>
          <td><strong>${w.risk_level}</strong></td><td>${w.fetched_at}</td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>`
    : '<p class="region-meta" style="padding:16px;">수집된 기상 스냅샷이 없습니다. 상단 [주요 거점 기상 일괄 수집]을 눌러주세요.</p>';

  document.getElementById('tab-db').innerHTML = `
    <table>
      <thead><tr><th>시도</th><th>시군</th><th>한우농가</th><th>한우두수</th><th>육우농가</th><th>육우두수</th><th>합계두수</th><th>출처</th><th>갱신시각</th></tr></thead>
      <tbody>
        ${data.cattleStats
          .map(
            (c) => `<tr>
          <td>${c.sido}</td><td><strong>${c.sigun}</strong></td>
          <td>${fmt(c.hanwoo_farms)}</td><td>${fmt(c.hanwoo_heads)}</td>
          <td>${fmt(c.beef_farms)}</td><td>${fmt(c.beef_heads)}</td>
          <td><strong>${fmt(c.total_heads)}</strong></td><td>${c.source}</td><td>${c.updated_at}</td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    errEl.textContent = '';
    const password = document.getElementById('admin-password').value;
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || '로그인 실패';
      return;
    }
    setToken(data.token);
    showDashboard();
    await loadOverview();
  };

  document.getElementById('btn-logout').onclick = () => {
    setToken('');
    showLock();
  };

  document.querySelectorAll('.admin-tabs button').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.admin-tabs button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ['ingest', 'sim', 'weather', 'db'].forEach((t) => {
        document.getElementById(`tab-${t}`).style.display = btn.dataset.tab === t ? 'block' : 'none';
      });
    };
  });

  document.getElementById('btn-refresh').onclick = loadOverview;

  document.getElementById('btn-collect-weather').onclick = async () => {
    const msg = document.getElementById('admin-action-msg');
    msg.textContent = '⏳ Open-Meteo 주요 10대 거점 기상·대기질 수집 중...';
    const res = await apiFetch('/api/admin/collect-weather', { method: 'POST' });
    const data = await res.json();
    msg.textContent = res.ok ? `✅ ${data.count}개 거점 기상 스냅샷 갱신 완료` : `❌ ${data.error}`;
    await loadOverview();
  };

  document.getElementById('btn-reseed').onclick = async () => {
    if (!confirm('cattle_stats 테이블을 초기 42개 시군 데이터로 복원하시겠습니까?')) return;
    const msg = document.getElementById('admin-action-msg');
    msg.textContent = '⏳ 초기 시드 복원 중...';
    const res = await apiFetch('/api/admin/reseed', { method: 'POST' });
    const data = await res.json();
    msg.textContent = res.ok ? `✅ ${data.count}개 시군 초기 데이터 복원 완료` : `❌ ${data.error}`;
    await loadOverview();
  };

  if (getToken()) {
    showDashboard();
    loadOverview().catch(() => {});
  }
});
