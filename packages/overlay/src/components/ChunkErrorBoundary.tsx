/**
 * Error boundary wrapping lazy-loaded overlay chunks (DrawingStage, Lightbox)
 * so dynamic import failures surface a clear user-facing error toast instead
 * of failing silently or crashing the overlay root.
 */
import type { ReactNode } from "react";
import { Component } from "react";

export interface ChunkErrorBoundaryProps {
  resetKey: string;
  onChunkError: () => void;
  children: ReactNode;
}

interface ChunkErrorBoundaryState {
  failedKey: string | null;
  hasError: boolean;
}

export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  constructor(props: ChunkErrorBoundaryProps) {
    super(props);
    this.state = { failedKey: null, hasError: false };
  }

  static getDerivedStateFromError(): Partial<ChunkErrorBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: ChunkErrorBoundaryProps,
    state: ChunkErrorBoundaryState,
  ): Partial<ChunkErrorBoundaryState> | null {
    if (state.hasError && state.failedKey === null) {
      return { failedKey: props.resetKey };
    }
    if (state.failedKey !== null && state.failedKey !== props.resetKey) {
      return { failedKey: null, hasError: false };
    }
    return null;
  }

  override componentDidCatch(): void {
    this.setState({ failedKey: this.props.resetKey, hasError: true });
    this.props.onChunkError();
  }

  override render(): ReactNode {
    if (this.state.hasError && this.state.failedKey === this.props.resetKey) {
      return null;
    }
    return this.props.children;
  }
}
