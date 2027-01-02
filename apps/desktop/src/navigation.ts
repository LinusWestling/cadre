export function isSameOrigin(target: string, trustedOrigin: string): boolean {
  try {
    return new URL(target).origin === new URL(trustedOrigin).origin;
  } catch {
    return false;
  }
}

export function isHttps(target: string): boolean {
  return URL.canParse(target) && new URL(target).protocol === 'https:';
}
