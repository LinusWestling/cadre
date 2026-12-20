const presets = {
  usageWarnPct: [70, 80, 90, 95, 100],
  idleSleepMin: [0, 10, 30, 60, 120],
  memoryLimitMb: [0, 1024, 2048, 4096, 8192],
  memoryStopMb: [0, 4096, 6144, 8192, 12288, 16384],
};

export type LimitField = keyof typeof presets;

function limitLabel(field: LimitField, value: number) {
  if (field === 'usageWarnPct') return value === 100 ? 'At the limit' : `${value}%`;
  if (value === 0) return field === 'memoryLimitMb' ? 'No limit' : 'Never';
  if (field === 'idleSleepMin') return value % 60 ? `After ${value} min` : `After ${value / 60} h`;
  const size = value % 1024 ? `${value} MB` : `${value / 1024} GB`;
  return field === 'memoryStopMb' ? `Above ${size}` : size;
}

/** Keep custom settings selectable and save in the original units regardless of the label. */
export function limitOptions(field: LimitField, current: number) {
  return [...new Set([...presets[field], current])]
    .sort((a, b) => a - b)
    .map((value) => ({ value, label: limitLabel(field, value) }));
}
