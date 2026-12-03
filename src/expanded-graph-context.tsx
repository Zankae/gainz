import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import ExpandedGraphView from './components/ExpandedGraphView';
import type { ExpandedGraphRequest } from './expanded-graph-math';
import { releaseLandscapeLockSession, startLandscapeLockSession } from './useLandscapeLock';

interface ExpandedGraphContextValue {
  isOpen: boolean;
  openExpandedGraph: (request: ExpandedGraphRequest) => void;
  closeExpandedGraph: () => void;
}

const ExpandedGraphContext = createContext<ExpandedGraphContextValue>({
  isOpen: false,
  openExpandedGraph: () => {},
  closeExpandedGraph: () => {},
});

export function useExpandedGraph() {
  return useContext(ExpandedGraphContext);
}

interface ActiveExpandedState {
  request: ExpandedGraphRequest;
  lockSessionId: number;
}

export function ExpandedGraphProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<ActiveExpandedState | null>(null);
  const activeRef = useRef<ActiveExpandedState | null>(null);
  activeRef.current = active;
  const pushedHistoryRef = useRef(false);

  const teardownExpanded = useCallback((popHistory: boolean) => {
    if (!activeRef.current) return;
    activeRef.current = null;
    setActive(null);
    releaseLandscapeLockSession();
    document.documentElement.classList.remove('expanded-graph-open');

    if (pushedHistoryRef.current) {
      pushedHistoryRef.current = false;
      if (popHistory && window.history.state?.gainzExpandedGraph) {
        window.history.back();
      }
    }
  }, []);

  const openExpandedGraph = useCallback((request: ExpandedGraphRequest) => {
    const lockSessionId = startLandscapeLockSession();
    try {
      navigator.vibrate?.(15);
    } catch {
      // Haptics are optional
    }

    if (!activeRef.current) {
      try {
        window.history.pushState({ gainzExpandedGraph: true }, '');
        pushedHistoryRef.current = true;
      } catch {
        pushedHistoryRef.current = false;
      }
    }

    document.documentElement.classList.add('expanded-graph-open');
    const nextState: ActiveExpandedState = { request, lockSessionId };
    activeRef.current = nextState;
    setActive(nextState);
  }, []);

  const closeExpandedGraph = useCallback(() => {
    teardownExpanded(true);
  }, [teardownExpanded]);

  useEffect(() => {
    if (!active) return;

    const onPopState = () => {
      if (activeRef.current) {
        pushedHistoryRef.current = false;
        teardownExpanded(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activeRef.current) {
        event.preventDefault();
        teardownExpanded(true);
      }
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, teardownExpanded]);

  useEffect(() => () => {
    if (activeRef.current) {
      releaseLandscapeLockSession();
      document.documentElement.classList.remove('expanded-graph-open');
    }
  }, []);

  const value = useMemo<ExpandedGraphContextValue>(
    () => ({
      isOpen: active !== null,
      openExpandedGraph,
      closeExpandedGraph,
    }),
    [active, openExpandedGraph, closeExpandedGraph],
  );

  return (
    <ExpandedGraphContext.Provider value={value}>
      {children}
      {active &&
        typeof document !== 'undefined' &&
        createPortal(
          <ExpandedGraphView
            request={active.request}
            lockSessionId={active.lockSessionId}
            onClose={closeExpandedGraph}
          />,
          document.body,
        )}
    </ExpandedGraphContext.Provider>
  );
}
