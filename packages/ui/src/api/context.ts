import { createContext, useContext } from 'react';
import type { ApiClient, ConnState } from './client.ts';

/** The host supplies one connection and error reporting. API hooks never need workspace or screen state. */
export const ApiContext = createContext<{
  api: ApiClient;
  conn: ConnState;
  toast: (text: string, level: 'error') => void;
} | null>(null);

export function useApiContext() {
  const value = useContext(ApiContext);
  if (!value) throw new Error('Missing ApiContext provider');
  return value;
}
