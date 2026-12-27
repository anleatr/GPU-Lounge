// A file size is metadata only. It must never influence submission, deduplication
// or the platform's completion state. AutoDL may supply only a rounded counter.
export const validSize = value => Number.isSafeInteger(value) && value > 0;

export function bytesFromReading(value, rate = false) {
  if (typeof value !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)\s*([KMGTPE]?)(i?)B(\/s)?$/i.exec(value.trim());
  if (!match || !!match[4] !== rate || (!match[2] && match[3])) return null;
  const exponent = ' KMGTPE'.indexOf(match[2].toUpperCase());
  const bytes = Math.round(Number(match[1]) * (match[3] ? 1024 : 1000) ** exponent);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

export function transferMetrics(item, averageSpeed) {
  const autoTotalSizeBytes = validSize(item.detectedSizeBytes) ? item.detectedSizeBytes : null;
  const totalSizeMode = item.totalSizeMode === 'unknown' ? 'unknown' : validSize(item.totalSizeBytes) ? 'manual' : 'auto';
  const totalSizeBytes = totalSizeMode === 'auto' ? autoTotalSizeBytes :
    totalSizeMode === 'manual' ? item.totalSizeBytes : null;
  const copiedBytes = bytesFromReading(item.copiedSize);
  const speedBytesPerSecond = item.tracking ? bytesFromReading(item.speed, true) : null;
  const known = item.status === 'copying' && item.tracking && totalSizeBytes !== null && copiedBytes !== null;
  const remaining = known ? totalSizeBytes - copiedBytes : null;
  const estimatedProgress = known ? Math.min(99.9, Math.floor(copiedBytes * 1000 / totalSizeBytes) / 10) : null;
  const etaSeconds = remaining > 0 && speedBytesPerSecond > 0
    ? Math.ceil(remaining / (averageSpeed || speedBytesPerSecond)) : null;
  return { totalSizeMode, totalSizeBytes, autoTotalSizeBytes, copiedBytes, speedBytesPerSecond, estimatedProgress, etaSeconds };
}
