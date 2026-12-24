// Trusted template. Only values validated by ExperimentSpec are interpolated.
export const options = { scenarios: { loadforge: { executor: 'constant-arrival-rate', rate: __TARGET_RPS__, timeUnit: '1s', duration: '__DURATION__s', preAllocatedVUs: 10, maxVUs: 100 } } };
export default function () { /* scenario request is supplied by the enumerated adapter */ }
