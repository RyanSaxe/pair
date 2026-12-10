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
}

export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  constructor(props: ChunkErrorBoundaryProps) {
    super(props);
    this.state = { failedKey: null };
  }

  static getDerivedStateFromError(): ChunkErrorBoundaryState {
    return { failedKey: "error" };
  }

  override componentDidCatch(): void {
    this.setState({ failedKey: this.props.resetKey });
    this.props.onChunkError();
  }

  override render(): ReactNode {
    if (this.state.failedKey === this.props.resetKey) return null;
    return this.props.children;
  }
}
