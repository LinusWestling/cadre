export const devices = [
  { value: 'desktop', label: 'Desktop', title: 'Desktop width', width: 0 },
  { value: 'tablet', label: 'Tablet', title: 'Tablet width', width: 768 },
  { value: 'phone', label: 'Phone', title: 'Phone width', width: 375 },
] as const;

export function frameBounds(available: number, preferred: number) {
  const max = Math.max(0, available);
  const min = Math.min(320, max);
  return { min, max, width: preferred === 0 ? max : Math.min(max, Math.max(preferred, min)) };
}

export function widthKey(key: string, current: number, min: number, max: number) {
  switch (key) {
    case 'Home':
      return min;
    case 'End':
      return max;
    case 'ArrowRight':
      return Math.min(max, current + 16);
    case 'ArrowLeft':
      return Math.max(min, current - 16);
    default:
      return null;
  }
}
