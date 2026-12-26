import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const VUS = Number(__ENV.VUS || 500);
const QUOTA = Number(__ENV.QUOTA || 20);
const REQUEST_TIMEOUT = __ENV.REQUEST_TIMEOUT || '60s';

const reserve201 = new Counter('reserve_201');
const reserve409 = new Counter('reserve_409');
const reserveOther = new Counter('reserve_other');
const authFailed = new Counter('auth_failed');
const authDuration = new Trend('auth_duration', true);
const reserveDuration = new Trend('reserve_duration', true);

export const options = {
  scenarios: {
    war_tiket: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: '120s',
    },
  },
  thresholds: {
    reserve_201: [`count==${QUOTA}`],
    reserve_409: [`count==${VUS - QUOTA}`],
    reserve_other: ['count==0'],
    auth_failed: ['count==0'],
  },
};

function extractAuthCookie(res) {
  const cookies = res.cookies && res.cookies.tixflow_token;
  if (cookies && cookies.length > 0) {
    return `tixflow_token=${cookies[0].value}`;
  }
  const setCookie = res.headers['Set-Cookie'] || res.headers['set-cookie'];
  if (typeof setCookie === 'string') {
    const match = setCookie.match(/tixflow_token=([^;]+)/);
    if (match) {
      return `tixflow_token=${match[1]}`;
    }
  }
  return null;
}

export function setup() {
  const orgRes = http.post(`${BASE_URL}/api/auth/demo/organizer`, null, {
    timeout: REQUEST_TIMEOUT,
  });
  if (orgRes.status !== 200) {
    fail(`Demo organizer login failed: HTTP ${orgRes.status} ${orgRes.body}`);
  }

  const organizerCookie = extractAuthCookie(orgRes);
  if (!organizerCookie) {
    fail('Demo organizer login did not return tixflow_token cookie');
  }

  const runId = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const startAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const endAt = new Date(Date.now() + (30 * 24 + 4) * 60 * 60 * 1000).toISOString();

  const payload = JSON.stringify({
    title: `War Tiket Load Test ${runId}`,
    description: 'Temporary OPEN_FIELD event created by loadtests/war-tiket.js to verify atomic quota locking.',
    category: 'FESTIVAL',
    venueName: 'Load Test Arena',
    city: 'Jakarta',
    bannerUrl: '/banners/open-field.svg',
    startAt,
    endAt,
    venuePreset: 'OPEN_FIELD',
    status: 'PUBLISHED',
    tiers: [
      {
        zoneKey: 'festival',
        name: 'Festival Standing',
        type: 'QUOTA',
        priceIdr: 250000,
        totalQuota: QUOTA,
        isActive: true,
        sortOrder: 1,
      },
    ],
  });

  const createRes = http.post(`${BASE_URL}/api/organizer/events`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Cookie: organizerCookie,
    },
    timeout: REQUEST_TIMEOUT,
  });

  if (createRes.status !== 201) {
    fail(`Failed to create temp event: HTTP ${createRes.status} ${createRes.body}`);
  }

  const created = createRes.json();
  const tier = created.tiers && created.tiers[0];
  if (!created.event || !created.event.id || !tier || !tier.id) {
    fail(`Unexpected create event response: ${createRes.body}`);
  }

  return {
    eventId: created.event.id,
    eventSlug: created.event.slug,
    tierId: tier.id,
    organizerCookie,
  };
}

export default function (data) {
  const buyerRes = http.post(`${BASE_URL}/api/auth/demo/buyer`, null, {
    timeout: REQUEST_TIMEOUT,
  });
  authDuration.add(buyerRes.timings.duration);

  const buyerCookie = extractAuthCookie(buyerRes);
  if (buyerRes.status !== 201 || !buyerCookie) {
    authFailed.add(1);
    check(buyerRes, { 'demo buyer login 201': (r) => r.status === 201 });
    return;
  }

  const reserveRes = http.post(
    `${BASE_URL}/api/orders/reserve`,
    JSON.stringify({
      eventId: data.eventId,
      seatIds: [],
      quotaItems: [{ tierId: data.tierId, quantity: 1 }],
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Cookie: buyerCookie,
      },
      timeout: REQUEST_TIMEOUT,
    },
  );
  reserveDuration.add(reserveRes.timings.duration);

  if (reserveRes.status === 201) {
    reserve201.add(1);
  } else if (reserveRes.status === 409) {
    reserve409.add(1);
  } else {
    reserveOther.add(1);
  }

  check(reserveRes, {
    'reserve returns 201 or 409': (r) => r.status === 201 || r.status === 409,
  });
}

export function teardown(data) {
  const detailRes = http.get(`${BASE_URL}/api/organizer/events/${data.eventId}`, {
    headers: { Cookie: data.organizerCookie },
    timeout: REQUEST_TIMEOUT,
  });

  if (detailRes.status !== 200) {
    fail(`Teardown verification failed: HTTP ${detailRes.status} ${detailRes.body}`);
  }

  const detail = detailRes.json();
  const tier = detail.tiers.find((t) => t.id === data.tierId);
  if (!tier) {
    fail(`Teardown could not locate tier ${data.tierId}`);
  }

  const reservedTotal = tier.heldCount + tier.soldCount;
  const oversold = Math.max(0, reservedTotal - QUOTA);

  const ok = check(tier, {
    'availableQuota is 0': (t) => t.availableQuota === 0,
    [`reserved count equals ${QUOTA}`]: () => reservedTotal === QUOTA,
    'oversold is 0': () => oversold === 0,
  });

  console.log(
    JSON.stringify({
      eventId: data.eventId,
      eventSlug: data.eventSlug,
      tierId: data.tierId,
      totalQuota: tier.totalQuota,
      availableQuota: tier.availableQuota,
      heldCount: tier.heldCount,
      soldCount: tier.soldCount,
      reservedTotal,
      oversold,
    }),
  );

  if (!ok) {
    fail(
      `Overselling or quota mismatch detected: availableQuota=${tier.availableQuota}, reservedTotal=${reservedTotal}, expected=${QUOTA}`,
    );
  }
}
