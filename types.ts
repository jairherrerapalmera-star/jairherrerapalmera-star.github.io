export enum NodeType {
  IMAGE = 'IMAGE',
  VIDEO = 'VIDEO',
  TEXT = 'TEXT' // Placeholder for future
}

export interface NodeData {
  id: string;
  type: NodeType;
  content: string; // Base64 or URL
  prompt: string;
  x: number;
  y: number;
  width: number;
  height: number;
  parentId?: string;
  childrenIds: string[];
  timestamp: number;
  meta?: {
    aspectRatio?: string;
    resolution?: string;
    videoUri?: string; // For Veo download link
    modelAlias?: string; // For displaying generation engine
  };
}

export interface CanvasState {
  viewportX: number;
  viewportY: number;
  zoom: number;
}

export interface Point {
  x: number;
  y: number;
}

// Veo / AI Studio specific window extension
declare global {
  interface AIStudio {
    hasSelectedApiKey: () => Promise<boolean>;
    openSelectKey: () => Promise<void>;
  }

  interface Window {
    aistudio?: AIStudio;
  }
}