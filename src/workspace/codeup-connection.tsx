import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CodeupStatus } from '../../lib/codeup.ts';

export const codeupRoute = '/codeup';
export const codeupSettingsRoute = '/settings/codeup';

export class CodeupRequestError extends Error {
  readonly kind: string;
  constructor(kind: string) {
    super(kind === 'invalid-connection' ? 'Check the organization ID and token permissions.'
      : kind === 'reconnect' ? 'Codeup access was denied. Replace the token in Settings.'
      : kind === 'change-unavailable' ? 'This merge request is unavailable or your account cannot access it.'
      : kind === 'author-search-denied' ? 'Organization search requires read-only Organization Members access.'
      : kind === 'not-connected' ? 'No Codeup account is connected.' : 'Could not reach Codeup. Try again.');
    this.kind = kind;
  }
}

export async function readCodeup<T>(path: string, init?: RequestInit) {
  try {
    const response = await fetch('/api/codeup/' + path, init);
    if (response.ok) return await response.json() as T;
    const value = await response.json();
    if (typeof value.error === 'string') throw new CodeupRequestError(value.error);
  } catch (error) {
    if (error instanceof CodeupRequestError) throw error;
  }
  throw new CodeupRequestError('unavailable');
}

const CodeupContext = createContext<{
  status?: CodeupStatus;
  error: string;
  reload(): Promise<void>;
  connect(organizationId: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
} | null>(null);

export function CodeupConnectionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<CodeupStatus>();
  const [error, setError] = useState('');
  const revision = useRef(0);
  const reload = useCallback(async () => {
    const request = ++revision.current;
    try {
      const next = await readCodeup<CodeupStatus>('status');
      if (revision.current === request) { setStatus(next); setError(''); }
    } catch {
      if (revision.current === request) setError('Could not check the Codeup connection.');
    }
  }, []);
  useEffect(() => {
    void reload();
    const focus = () => { void reload(); };
    window.addEventListener('focus', focus);
    return () => { window.removeEventListener('focus', focus); revision.current++; };
  }, [reload]);
  const change = useCallback(async (init: RequestInit) => {
    const next = await readCodeup<CodeupStatus>('connection', init);
    revision.current++;
    setStatus(next);
    setError('');
  }, []);
  const value = useMemo(() => ({
    status, error, reload,
    connect: (organizationId: string, token: string) => change({ method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organizationId, token }) }),
    disconnect: () => change({ method: 'DELETE' }),
  }), [status, error, reload, change]);
  return <CodeupContext.Provider value={value}>{children}</CodeupContext.Provider>;
}

export function useCodeup() {
  const value = useContext(CodeupContext);
  if (!value) throw new Error('Codeup connection provider is missing');
  return value;
}
