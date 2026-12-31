import type { PreviewSelection } from '../../../state/previewLink.ts';

export interface ViewerProps {
  item: PreviewSelection;
  /** Signed URL of the file. */
  url: string;
  /** Slot in the viewer bar for tool controls. */
  setTools: (node: React.ReactNode) => void;
  /** Call once there is something to see (the file or an error). The previous document stays until then. */
  onReady: () => void;
}
