import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { ComposerReference } from './composer-references.ts';
import { readComposerWebReferences, subscribeComposerWebReferences } from './composer-context-model.ts';

export { composerReferenceMime, droppedComposerReference, quoteFileSelection, readDroppedComposerReference, registerComposerWebReference } from './composer-context-model.ts';

type ComposerTarget = {
  hostId: string;
  threadId?: string;
  insertReference?(reference: ComposerReference): void;
  appendPrompt?(text: string): void;
};
const ComposerContext = createContext<ComposerTarget | undefined>(undefined);

/** Keep an open file menu from inserting into a different chat after navigation. */
export function ScopedComposerContext({ scope, hostId, threadId, insertReference, appendPrompt, children }: ComposerTarget & {
  scope: string; children: ReactNode;
}) {
  const handlers = useRef({ insertReference, appendPrompt });
  useLayoutEffect(() => { handlers.current = { insertReference, appendPrompt }; });
  const lifetime = useMemo(() => ({ active: false }), [scope, hostId, threadId]);
  useLayoutEffect(() => { lifetime.active = true; return () => { lifetime.active = false; }; }, [lifetime]);
  const value = useMemo<ComposerTarget>(() => ({ hostId, threadId,
    insertReference: insertReference ? reference => {
      if (lifetime.active) handlers.current.insertReference?.(reference);
    } : undefined,
    appendPrompt: appendPrompt ? text => {
      if (lifetime.active) handlers.current.appendPrompt?.(text);
    } : undefined,
  }), [hostId, threadId, lifetime, !!insertReference, !!appendPrompt]);
  return <ComposerContext value={value}>{children}</ComposerContext>;
}

export function useComposerContext() { return useContext(ComposerContext); }

export function useComposerWebReferences(hostId: string, threadId?: string): readonly ComposerReference[] {
  const subscribe = useCallback((listener: () => void) => subscribeComposerWebReferences(hostId, threadId, listener), [hostId, threadId]);
  const read = useCallback(() => readComposerWebReferences(hostId, threadId), [hostId, threadId]);
  return useSyncExternalStore(subscribe, read);
}
