import React, { useState, useRef, useEffect, useCallback } from 'react';
import { NodeData, NodeType, CanvasState, Point } from './types';
import Node from './components/Node';
import ControlPanel from './components/ControlPanel';
import InspectorPanel from './components/InspectorPanel';
import VideoModal from './components/VideoModal';
import CombineModal from './components/CombineModal';
import { generateImage, editImage, combineImages, generateVideo } from './services/geminiService';
import { GitMerge } from 'lucide-react';

// Transparent 1x1 pixel for placeholder nodes
const PLACEHOLDER_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

// Constants for Layout - Updated for Tighter Spacing (Requirement 1)
const NODE_WIDTH = 208; // w-52 (208px)
const NODE_HEIGHT = 240; // 208px image + 32px header
const NODE_GAP = 4; // 4px visual gap (Tight spacing requirement)
// Collision check thresholds (center to center distance must be > these values)
const COL_W = NODE_WIDTH + NODE_GAP;
const COL_H = NODE_HEIGHT + NODE_GAP;

const App: React.FC = () => {
  // --- State ---
  const [nodes, setNodes] = useState<NodeData[]>([]);
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
  
  // Viewport now maps directly to CSS transform
  const [viewport, setViewport] = useState<CanvasState>({ viewportX: 0, viewportY: 0, zoom: 1 });
  
  // Interaction State
  const [isDraggingCanvas, setIsDraggingCanvas] = useState(false);
  const [lastMousePos, setLastMousePos] = useState<Point>({ x: 0, y: 0 });
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  
  // Store original positions for revert logic
  const [dragStartPositions, setDragStartPositions] = useState<Record<string, Point>>({});
  
  // Logic State
  const [isGenerating, setIsGenerating] = useState(false); // Global flag
  const [generatingNodeId, setGeneratingNodeId] = useState<string | null>(null); // Specific node spinner
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; visible: boolean }>({ x: 0, y: 0, visible: false });
  const [quickGenPrompt, setQuickGenPrompt] = useState('');
  
  // Progress State
  const [progress, setProgress] = useState(0);
  const progressIntervalRef = useRef<any>(null);

  // Modal State
  const [videoModalOpen, setVideoModalOpen] = useState(false);
  const [videoSourceNode, setVideoSourceNode] = useState<NodeData | null>(null);
  
  // Combine Modal State
  const [combineModalOpen, setCombineModalOpen] = useState(false);
  const [combineData, setCombineData] = useState<{ main: NodeData, refs: NodeData[] } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  // --- Helpers ---
  
  // Helper to convert screen coordinates to world coordinates accounting for CSS Transform
  const screenToWorld = useCallback((screenX: number, screenY: number) => {
    return {
      x: (screenX - viewport.viewportX) / viewport.zoom,
      y: (screenY - viewport.viewportY) / viewport.zoom,
    };
  }, [viewport]);

  // Progress Simulation Helper
  const startProgressSimulation = () => {
    setProgress(0);
    if (progressIntervalRef.current) clearInterval(progressIntervalRef.current);
    
    progressIntervalRef.current = setInterval(() => {
        setProgress(prev => {
            if (prev >= 98) return 98;
            const remaining = 100 - prev;
            const step = Math.max(1, Math.floor(remaining * 0.1)); 
            return prev + (Math.random() < 0.7 ? step : 0);
        });
    }, 400);
  };

  const stopProgressSimulation = () => {
    if (progressIntervalRef.current) clearInterval(progressIntervalRef.current);
    setProgress(100);
  };

  // --- Auto Layout & Collision ---

  // Refined collision check using specific rectangular bounds + gap
  // Now accepts 'candidates' to check against specific node list state
  const checkCollision = (x: number, y: number, candidates: NodeData[], excludeId?: string): boolean => {
      // Check if the center (x,y) overlaps with any existing node's reserved space
      for (const node of candidates) {
          if (node.id === excludeId) continue;
          
          const dx = Math.abs(node.x - x);
          const dy = Math.abs(node.y - y);
          
          // Strict Rectangular Collision:
          if (dx < COL_W && dy < COL_H) {
              return true;
          }
      }
      return false;
  };

  // Find the nearest strict available position using a spiral/grid search
  const findStrictAvailablePosition = (startX: number, startY: number, excludeId?: string): Point => {
      // Use current 'nodes' state for placement
      if (!checkCollision(startX, startY, nodes, excludeId)) return { x: startX, y: startY };

      const step = Math.max(COL_W, COL_H); // Step by the largest dimension to skip full nodes
      let ring = 1;
      
      // Safety limit
      while (ring < 20) {
          // Check positions in a square ring around the center
          for (let x = -ring; x <= ring; x++) {
              for (let y = -ring; y <= ring; y++) {
                  // Only check the edge of the ring to avoid redundant checks
                  if (Math.abs(x) !== ring && Math.abs(y) !== ring) continue;
                  
                  const targetX = startX + (x * step);
                  const targetY = startY + (y * step);
                  
                  if (!checkCollision(targetX, targetY, nodes, excludeId)) {
                      return { x: targetX, y: targetY };
                  }
              }
          }
          ring++;
      }
      
      return { x: startX + step, y: startY + step };
  };

  const getClosestAspectRatio = (width: number, height: number): string => {
      const ratio = width / height;
      const targets = [
          { name: "1:1", value: 1.0 },
          { name: "16:9", value: 16/9 },
          { name: "9:16", value: 9/16 },
          { name: "4:3", value: 4/3 },
          { name: "3:4", value: 3/4 },
          { name: "4:5", value: 0.8 }
      ];
      let closest = targets[0];
      let minDiff = Math.abs(ratio - targets[0].value);
      for (let i = 1; i < targets.length; i++) {
          const diff = Math.abs(ratio - targets[i].value);
          if (diff < minDiff) {
              minDiff = diff;
              closest = targets[i];
          }
      }
      return closest.name;
  };

  // --- Canvas Interaction ---
  
  const handleWheel = useCallback((e: React.WheelEvent) => {
    // Zoom logic for CSS Transform
    e.preventDefault();
    e.stopPropagation();

    const zoomSensitivity = 0.001;
    const delta = -e.deltaY * zoomSensitivity; 
    const newZoom = Math.min(Math.max(viewport.zoom + delta, 0.1), 3);
    
    // Calculate world point under cursor before zoom
    // We want this world point to stay under the cursor after zoom
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    
    // World coordinates under mouse: (Mouse - Translate) / Scale
    const worldX = (mouseX - viewport.viewportX) / viewport.zoom;
    const worldY = (mouseY - viewport.viewportY) / viewport.zoom;
    
    // New Translate: Mouse - (World * NewScale)
    const newViewportX = mouseX - worldX * newZoom;
    const newViewportY = mouseY - worldY * newZoom;

    setViewport({
        zoom: newZoom,
        viewportX: newViewportX,
        viewportY: newViewportY
    });
  }, [viewport]);

  const handleMouseDown = (e: React.MouseEvent) => {
    // Canvas Dragging
    // Explicitly check for the root container ID to capture clicks anywhere on the background
    if ((e.target as HTMLElement).id === 'canvas-root') {
        if (e.button === 0 || e.button === 1) { 
            setIsDraggingCanvas(true);
            setLastMousePos({ x: e.clientX, y: e.clientY });
            setSelectedNodeIds(new Set()); 
            setContextMenu({ ...contextMenu, visible: false });
        } else if (e.button === 2) { 
             e.preventDefault();
             setContextMenu({ x: e.clientX, y: e.clientY, visible: true });
        }
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDraggingCanvas) {
      const dx = e.clientX - lastMousePos.x;
      const dy = e.clientY - lastMousePos.y;
      setViewport(prev => ({
        ...prev,
        viewportX: prev.viewportX + dx,
        viewportY: prev.viewportY + dy
      }));
      setLastMousePos({ x: e.clientX, y: e.clientY });
    } else if (draggedNodeId) {
        // Dragging a node in World Space
        const dx = (e.clientX - lastMousePos.x) / viewport.zoom;
        const dy = (e.clientY - lastMousePos.y) / viewport.zoom;

        setNodes(prev => prev.map(n => {
            if (n.id === draggedNodeId || (selectedNodeIds.has(n.id) && selectedNodeIds.has(draggedNodeId))) {
                return { ...n, x: n.x + dx, y: n.y + dy };
            }
            return n;
        }));
        setLastMousePos({ x: e.clientX, y: e.clientY });
    }
  };

  const handleMouseUp = () => {
    if (draggedNodeId) {
        // REVERT LOGIC: Check if new position is valid. If not, revert to start position.
        setNodes(prev => {
            const currentNodes = [...prev];
            let collisionDetected = false;
            
            // Check all moved nodes for collisions against the rest of the world
            for (const node of currentNodes) {
                // If this node was moved (it's the dragged one or part of selection)
                if (node.id === draggedNodeId || (selectedNodeIds.has(node.id) && selectedNodeIds.has(draggedNodeId))) {
                    // Check collision against all other nodes
                    if (checkCollision(node.x, node.y, currentNodes, node.id)) {
                        collisionDetected = true;
                        break;
                    }
                }
            }

            if (collisionDetected) {
                // Revert all moved nodes to their original positions
                return currentNodes.map(n => {
                    if (dragStartPositions[n.id]) {
                        return { ...n, x: dragStartPositions[n.id].x, y: dragStartPositions[n.id].y };
                    }
                    return n;
                });
            }

            // No collision, keep current positions
            return currentNodes;
        });
    }
    
    setIsDraggingCanvas(false);
    setDraggedNodeId(null);
    setDragStartPositions({});
  };

  // --- Node Logic ---

  const addNode = (content: string, prompt: string, type: NodeType, x: number, y: number, parentId?: string, meta?: any) => {
    const newNode: NodeData = {
      id: crypto.randomUUID(),
      type,
      content,
      prompt,
      x,
      y,
      width: NODE_WIDTH, // Fixed Width
      height: NODE_HEIGHT, // Fixed Height
      parentId,
      childrenIds: [],
      timestamp: Date.now(),
      meta
    };

    setNodes(prev => {
        const updated = [...prev, newNode];
        if (parentId) {
            const parentIndex = updated.findIndex(n => n.id === parentId);
            if (parentIndex >= 0) {
                updated[parentIndex] = {
                    ...updated[parentIndex],
                    childrenIds: [...updated[parentIndex].childrenIds, newNode.id]
                };
            }
        }
        return updated;
    });
    return newNode.id;
  };

  const handleNodeSelect = (id: string, multi: boolean) => {
    if (multi) {
        setSelectedNodeIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    } else {
        setSelectedNodeIds(new Set([id]));
    }
  };
  
  const onNodeMouseDown = (e: React.MouseEvent, nodeId: string) => {
      e.stopPropagation();
      setLastMousePos({ x: e.clientX, y: e.clientY });
      setDraggedNodeId(nodeId);
      
      // Store start positions for ALL potentially moved nodes for revert logic
      const startPos: Record<string, Point> = {};
      
      // Logic: If I click a node that is part of a selection, I move the whole selection.
      // If I click a node NOT in selection, I select it (and deselect others unless CTRL), then move it.
      
      const isMultiSelect = selectedNodeIds.has(nodeId);
      
      nodes.forEach(n => {
          if (n.id === nodeId || (isMultiSelect && selectedNodeIds.has(n.id))) {
              startPos[n.id] = { x: n.x, y: n.y };
          }
      });
      setDragStartPositions(startPos);
  };

  // --- Generation Logic ---

  const handleGenerate = async (prompt: string, modelAlias: 'nano-2.5' | 'nano-3.0') => {
    setIsGenerating(true);
    
    // Find safe center position
    // Center of screen converted to world
    const rect = containerRef.current?.getBoundingClientRect();
    const centerX = rect ? rect.width / 2 : window.innerWidth / 2;
    const centerY = rect ? rect.height / 2 : window.innerHeight / 2;
    const worldPos = screenToWorld(centerX, centerY);
    
    const safePos = findStrictAvailablePosition(worldPos.x, worldPos.y);

    const modelDisplayName = modelAlias === 'nano-3.0' ? 'Nano Banana 3.0' : 'Nano Banana 2.5';
    const placeholderId = addNode(PLACEHOLDER_IMAGE, prompt, NodeType.IMAGE, safePos.x, safePos.y, undefined, {
        modelAlias: modelDisplayName
    });
    
    setGeneratingNodeId(placeholderId);
    startProgressSimulation();

    try {
        const resultBase64 = await generateImage(prompt, modelAlias);
        setNodes(prev => prev.map(n => {
            if (n.id === placeholderId) return { ...n, content: resultBase64 };
            return n;
        }));
    } catch (e) {
        setNodes(prev => prev.filter(n => n.id !== placeholderId));
    } finally {
        stopProgressSimulation();
        setGeneratingNodeId(null);
        setIsGenerating(false);
    }
  };

  const handleDirectUpload = (base64: string) => {
    let targetX, targetY;
    
    if (nodes.length > 0) {
        const lastNode = nodes[nodes.length - 1];
        targetX = lastNode.x;
        targetY = lastNode.y + COL_H; // Place below last node using height+gap
    } else {
        const worldPos = screenToWorld(window.innerWidth/2, window.innerHeight/2);
        targetX = worldPos.x;
        targetY = worldPos.y;
    }

    const safePos = findStrictAvailablePosition(targetX, targetY);
    
    const img = new Image();
    img.onload = () => {
        const ratio = getClosestAspectRatio(img.width, img.height);
        addNode(base64, "Uploaded Image", NodeType.IMAGE, safePos.x, safePos.y, undefined, {
            modelAlias: 'Imported',
            aspectRatio: ratio
        });
    };
    img.onerror = () => {
        addNode(base64, "Uploaded Image", NodeType.IMAGE, safePos.x, safePos.y, undefined, {
            modelAlias: 'Imported',
            aspectRatio: '1:1'
        });
    };
    img.src = base64;
  };

  const handleBranch = async (
      parentNode: NodeData, 
      newPrompt: string, 
      modelAlias: 'nano-2.5' | 'nano-3.0',
      config: { aspectRatio: string, resolution: string }
    ) => {
      
      const idealX = parentNode.x + COL_W; // Place to the right
      const idealY = parentNode.y;
      const safePos = findStrictAvailablePosition(idealX, idealY);
      
      const modelDisplayName = modelAlias === 'nano-3.0' ? 'Nano Banana 3.0' : 'Nano Banana 2.5';
      const meta = {
          modelAlias: `${modelDisplayName} (Variation)`,
          aspectRatio: config?.aspectRatio,
          resolution: config?.resolution
      };

      const placeholderId = addNode(PLACEHOLDER_IMAGE, newPrompt, NodeType.IMAGE, safePos.x, safePos.y, parentNode.id, meta);
      
      setGeneratingNodeId(placeholderId);
      startProgressSimulation();

      try {
          const resultBase64 = await editImage(parentNode.content, newPrompt, modelAlias, config);
          setNodes(prev => prev.map(n => {
            if (n.id === placeholderId) return { ...n, content: resultBase64 };
            return n;
          }));
      } catch (e) {
          setNodes(prev => prev.filter(n => n.id !== placeholderId));
      } finally {
          stopProgressSimulation();
          setGeneratingNodeId(null);
      }
  };

  const handleCombineClick = () => {
      if (selectedNodeIds.size < 2) return;
      const selectedNodesInOrder: NodeData[] = [];
      selectedNodeIds.forEach(id => {
          const node = nodes.find(n => n.id === id);
          if (node) selectedNodesInOrder.push(node);
      });
      if (selectedNodesInOrder.length < 2) return;

      const mainNode = selectedNodesInOrder[0];
      const refs = selectedNodesInOrder.slice(1);
      setCombineData({ main: mainNode, refs });
      setCombineModalOpen(true);
  };

  const handleCombineGeneration = async (
      instruction: string, 
      modelAlias: 'nano-2.5' | 'nano-3.0', 
      config: { aspectRatio: string, resolution: string }
    ) => {
      if (!combineData) return;
      
      setIsGenerating(true);
      setCombineModalOpen(false); 
      
      const { main, refs } = combineData;
      const allImages = [main.content, ...refs.map(r => r.content)];
      
      const safePos = findStrictAvailablePosition(main.x + COL_W, main.y);
      const modelDisplayName = modelAlias === 'nano-3.0' ? 'Nano Banana 3.0' : 'Nano Banana 2.5';

      const placeholderId = addNode(PLACEHOLDER_IMAGE, instruction, NodeType.IMAGE, safePos.x, safePos.y, main.id, {
        modelAlias: `${modelDisplayName} (Combine)`,
        aspectRatio: config.aspectRatio,
        resolution: config.resolution
      });

      setGeneratingNodeId(placeholderId);
      startProgressSimulation();

      try {
          const result = await combineImages(allImages, instruction, modelAlias, config);
          setNodes(prev => prev.map(n => {
              if (n.id === placeholderId) return { ...n, content: result };
              return n;
          }));
      } catch (e) {
         setNodes(prev => prev.filter(n => n.id !== placeholderId));
      } finally {
          stopProgressSimulation();
          setGeneratingNodeId(null);
          setIsGenerating(false);
          setCombineData(null);
      }
  };

  const handleQuickGenerate = async () => {
      if (!quickGenPrompt) return;
      setIsGenerating(true);
      setContextMenu({ ...contextMenu, visible: false });
      
      const worldPos = screenToWorld(contextMenu.x, contextMenu.y);
      const safePos = findStrictAvailablePosition(worldPos.x, worldPos.y);
      
      const placeholderId = addNode(PLACEHOLDER_IMAGE, quickGenPrompt, NodeType.IMAGE, safePos.x, safePos.y, undefined, {
          modelAlias: 'Nano Banana 3.0 (Quick)'
      });

      setGeneratingNodeId(placeholderId);
      startProgressSimulation();

      try {
          const result = await generateImage(quickGenPrompt);
          setNodes(prev => prev.map(n => {
              if (n.id === placeholderId) return { ...n, content: result };
              return n;
          }));
          setQuickGenPrompt('');
      } catch(e) {
          setNodes(prev => prev.filter(n => n.id !== placeholderId));
      } finally {
          stopProgressSimulation();
          setGeneratingNodeId(null);
          setIsGenerating(false);
      }
  };

  const handleVeoGeneration = async (sourceNode: NodeData, prompt: string, resolution: '720p'|'1080p', aspect: '16:9'|'9:16', duration: string = '8', fps: string = '24', model: 'veo-3.1' | 'klim-2.5' = 'veo-3.1', lastFrameImage?: string) => {
      // Logic reused for both Modal (legacy support) and Node Panel (new)
      setVideoModalOpen(false); 
      setIsGenerating(true); 
      
      // Calculate position relative to source
      const idealX = sourceNode.x + COL_W;
      const safePos = findStrictAvailablePosition(idealX, sourceNode.y);

      // Determine model display name
      let modelDisplayName = 'Veo 3.1 Fast';
      if (model === 'klim-2.5') {
          modelDisplayName = 'KLIM 2.5 Turbo';
      } else if (resolution === '1080p') {
          modelDisplayName = 'Veo 3.1 Pro';
      }

      // USE SOURCE NODE CONTENT AS THUMBNAIL (Fall back to placeholder if generic)
      const thumbnailContent = sourceNode.content || PLACEHOLDER_IMAGE;

      const placeholderId = addNode(thumbnailContent, prompt, NodeType.VIDEO, safePos.x, safePos.y, sourceNode.id, {
          resolution,
          aspectRatio: aspect,
          duration, // Store metadata
          fps,      // Store metadata
          modelAlias: modelDisplayName
      });

      setGeneratingNodeId(placeholderId);
      startProgressSimulation();

      try {
          // Pass new params to service
          const { videoUri } = await generateVideo(sourceNode.content, prompt, resolution, aspect, lastFrameImage);
          setNodes(prev => prev.map(n => {
              if (n.id === placeholderId) return { 
                  ...n, 
                  content: thumbnailContent, // Keep the thumbnail
                  meta: { ...n.meta, videoUri } 
              };
              return n;
          }));
      } catch (e) {
          console.error(e);
          setNodes(prev => prev.filter(n => n.id !== placeholderId));
          alert("Video Generation Failed. Ensure valid API Key.");
      } finally {
          setIsGenerating(false);
          setVideoSourceNode(null);
          setGeneratingNodeId(null);
          stopProgressSimulation();
      }
  };

  // --- Rendering ---
  
  const getSelectedNode = () => {
      if (selectedNodeIds.size === 1) {
          return nodes.find(n => n.id === Array.from(selectedNodeIds)[0]) || null;
      }
      return null;
  };

  const renderConnections = () => {
      return nodes.map(node => {
          if (!node.parentId) return null;
          const parent = nodes.find(n => n.id === node.parentId);
          if (!parent) return null;
          
          // Connection Calculation: Edge to Edge
          const halfWidth = NODE_WIDTH / 2;
          
          // Source: Right Docking Point of Parent
          const sourceX = parent.x + halfWidth; 
          const sourceY = parent.y;

          // Target: Left Docking Point of Child
          const targetX = node.x - halfWidth; 
          const targetY = node.y;

          // Bezier control points offset
          const cpOffset = 80;

          return (
              <path
                key={`${parent.id}-${node.id}`}
                d={`M ${sourceX} ${sourceY} C ${sourceX + cpOffset} ${sourceY}, ${targetX - cpOffset} ${targetY}, ${targetX} ${targetY}`}
                stroke="#475569" // Slate-600
                strokeWidth={2}
                strokeDasharray="5,5" // Dotted Line
                fill="none"
              />
          );
      });
  };

  return (
    <div 
        ref={containerRef}
        id="canvas-root"
        className="w-full h-screen relative bg-slate-950 overflow-hidden select-none"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
    >
      {/* Background Grid - Adjusted for Transform */}
      <div 
        id="canvas-bg"
        className="absolute inset-0 opacity-10 pointer-events-none"
        style={{
            backgroundImage: 'radial-gradient(circle, #94a3b8 1px, transparent 1px)',
            backgroundSize: `${30 * viewport.zoom}px ${30 * viewport.zoom}px`,
            backgroundPosition: `${viewport.viewportX}px ${viewport.viewportY}px`
        }}
      />

      {/* World Container - THE PERFORMANCE LAYER */}
      {/* pointer-events-none ensures drag/pan works on the root bg even if this layer moves */}
      <div 
        id="world-container"
        className="absolute top-0 left-0 w-full h-full transform-gpu pointer-events-none"
        style={{
            transform: `translate(${viewport.viewportX}px, ${viewport.viewportY}px) scale(${viewport.zoom})`,
            transformOrigin: '0 0'
        }}
      >
          {/* Connections Layer */}
          <svg className="absolute top-[-50000px] left-[-50000px] w-[100000px] h-[100000px] pointer-events-none z-0 overflow-visible">
              <g transform="translate(50000, 50000)"> {/* Offset to handle negative coordinates */}
                 {renderConnections()}
              </g>
          </svg>

          {/* Nodes Layer */}
          {nodes.map(node => (
              <div 
                key={node.id} 
                className="absolute"
                style={{
                    left: node.x,
                    top: node.y,
                    transform: 'translate(-50%, -50%)' // Center the node on its coordinate
                }}
                onMouseDown={(e) => onNodeMouseDown(e, node.id)}
              >
                 <Node 
                    node={node}
                    isSelected={selectedNodeIds.has(node.id)}
                    isProcessing={generatingNodeId === node.id}
                    progress={generatingNodeId === node.id ? progress : undefined}
                    onSelect={handleNodeSelect}
                    onBranch={(prompt, model, config) => handleBranch(node, prompt, model, config!)}
                    onGenerateVideo={(prompt, res, aspect, dur, fps, model, lastFrame) => handleVeoGeneration(node, prompt, res, aspect, dur, fps, model, lastFrame)}
                 />
              </div>
          ))}
      </div>

      {/* UI Controls */}
      <ControlPanel 
        onGenerate={handleGenerate} 
        onUpload={handleDirectUpload}
        isGenerating={isGenerating} 
      />
      <InspectorPanel 
        node={getSelectedNode()} 
        onClose={() => setSelectedNodeIds(new Set())} 
        onDelete={(id) => {
            setNodes(prev => prev.filter(n => n.id !== id));
            setSelectedNodeIds(prev => { const n = new Set(prev); n.delete(id); return n; });
        }}
      />

      {/* Floating Combine Button */}
      {selectedNodeIds.size > 1 && (
          <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-40 animate-in slide-in-from-bottom-5">
              <button 
                onClick={handleCombineClick}
                disabled={isGenerating}
                className="flex items-center gap-2 px-6 py-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-full font-bold shadow-xl shadow-indigo-900/50 transition-transform hover:scale-105"
              >
                 <GitMerge size={20} /> Combinar {selectedNodeIds.size} Imágenes
              </button>
          </div>
      )}

      {/* Quick Generate Context Menu */}
      {contextMenu.visible && (
          <div 
            className="absolute z-50 bg-slate-800 border border-slate-700 p-3 rounded-lg shadow-xl w-64"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
          >
              <h4 className="text-xs font-bold text-slate-400 mb-2 uppercase">Quick Generate Here</h4>
              <input 
                 autoFocus
                 type="text" 
                 placeholder="Enter prompt..." 
                 className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-sm text-white focus:outline-none focus:border-indigo-500 mb-2"
                 value={quickGenPrompt}
                 onChange={(e) => setQuickGenPrompt(e.target.value)}
                 onKeyDown={(e) => e.key === 'Enter' && handleQuickGenerate()}
              />
              <button onClick={handleQuickGenerate} className="w-full bg-indigo-600 text-xs py-1 rounded text-white font-bold">
                  Generate
              </button>
          </div>
      )}

      {/* Video Modal (Legacy/Alternative access via state only) */}
      {videoSourceNode && (
          <VideoModal 
            isOpen={videoModalOpen} 
            sourceNode={videoSourceNode} 
            onClose={() => setVideoModalOpen(false)}
            onGenerate={(source, p, r, a) => handleVeoGeneration(source, p, r, a)}
            isProcessing={isGenerating}
          />
      )}
      
      {/* Combine Modal */}
      {combineData && (
          <CombineModal
             isOpen={combineModalOpen}
             onClose={() => setCombineModalOpen(false)}
             mainNode={combineData.main}
             referenceNodes={combineData.refs}
             onGenerate={handleCombineGeneration}
             isProcessing={isGenerating}
          />
      )}
    </div>
  );
};

export default App;