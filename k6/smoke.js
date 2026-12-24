import http from 'k6/http';
import { check } from 'k6';
export const options = { vus: 1, iterations: 3, thresholds: { http_req_failed: ['rate<0.01'] } };
export default function () {
  const base = __ENV.LOADFORGE_BASE_URL || 'http://localhost:8080';
  const health = base.endsWith('/health') ? base : `${base.replace(/\/$/, '')}/health`;
  const response = http.get(health);
  check(response, { 'health is ready': (item) => item.status === 200 });
}
