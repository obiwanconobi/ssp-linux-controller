import { Component, type ReactNode } from 'react';

interface LazyBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface LazyBoundaryState {
  failed: boolean;
}

/**
 * Keep a failed lazy chunk from taking down the shell. A stale WebView cache
 * can briefly serve an index that references a chunk the server no longer has;
 * the rest of the app should stay usable until the next reload.
 */
export class LazyBoundary extends Component<LazyBoundaryProps, LazyBoundaryState> {
  state: LazyBoundaryState = { failed: false };

  static getDerivedStateFromError(): LazyBoundaryState {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
