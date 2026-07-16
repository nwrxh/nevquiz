// hooks/useExamProctoring.ts
'use client';

import { useEffect, useState, useRef, useCallback, type RefObject } from 'react';

interface ProctoringViolation {
  type: string;
  timestamp: Date;
  details: string;
}

interface UseExamProctoringProps {
  examId: string;
  attemptId: string;
  studentId?: string;
  studentName?: string;
  studentEmail?: string;
  lecturerId?: string;
  examTitle?: string;
  maxViolations?: number;
  onViolation?: (violation: ProctoringViolation) => void;
  onMaxViolations?: () => void;
  useFaceProctoring?: boolean;
  videoRef?: RefObject<HTMLVideoElement | null>;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  saveToAPI?: boolean;
  faceDetectionInterval?: number;
  qualityCheckInterval?: number;
}

type FaceStatus = 'loading' | 'present' | 'missing' | 'disabled';
type CameraQuality = 'good' | 'poor' | 'blocked';
type CameraPermissionState = 'unknown' | 'prompt' | 'granted' | 'denied' | 'unsupported';

export default function useExamProctoring({
  examId,
  attemptId,
  studentId,
  studentName,
  studentEmail,
  lecturerId,
  examTitle,
  maxViolations = 3,
  onViolation,
  onMaxViolations,
  useFaceProctoring = false,
  videoRef,
  canvasRef,
  saveToAPI = false,
  faceDetectionInterval = 500,
  qualityCheckInterval = 2000,
}: UseExamProctoringProps) {
  // ============================================================
  // STATE
  // ============================================================
  
  const [violations, setViolations] = useState<ProctoringViolation[]>([]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isTabActive, setIsTabActive] = useState(true);
  const [faceStatus, setFaceStatus] = useState<FaceStatus>('disabled');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraPermission, setCameraPermission] = useState<CameraPermissionState>('unknown');
  const [faceMissingDuration, setFaceMissingDuration] = useState(0);
  const [cameraQuality, setCameraQuality] = useState<CameraQuality>('good');
  const [cameraObstructed, setCameraObstructed] = useState(false);
  const [obstructionStartTime, setObstructionStartTime] = useState<number | null>(null);
  const [isInitializing, setIsInitializing] = useState(false);

  // ============================================================
  // CONSTANTS
  // ============================================================
  
  const FACE_MISSING_THRESHOLD_SECONDS = 30;
  const OBSTRUCTION_THRESHOLD_SECONDS = 30;

  // ============================================================
  // REFS
  // ============================================================
  
  const examSubmittedRef = useRef(false);
  const mountedRef = useRef(true);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraActiveRef = useRef(false);
  const faceDetectionIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const qualityCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const faceDetectionRunningRef = useRef(false);
  const faceMissingStartRef = useRef<number | null>(null);
  const lastFrameRef = useRef<ImageData | null>(null);
  const frameCountRef = useRef(0);
  const initAttemptRef = useRef(0);
  const maxInitAttempts = 3;

  // ============================================================
  // VIOLATION MANAGEMENT
  // ============================================================

  const getSeverityFromType = useCallback((type: string): string => {
    const criticalTypes = [
      'MAX_VIOLATIONS_EXCEEDED',
      'FACE_MISSING_30_SECONDS',
      'CAMERA_OBSTRUCTED',
      'CAMERA_BLOCKED',
    ];
    const highTypes = ['TAB_SWITCH', 'SCREENSHOT_ATTEMPT', 'FULLSCREEN_EXIT', 'CAMERA_DISABLED'];
    const mediumTypes = ['COPY_ATTEMPT', 'PASTE_ATTEMPT'];

    if (criticalTypes.includes(type)) return 'critical';
    if (highTypes.includes(type)) return 'high';
    if (mediumTypes.includes(type)) return 'medium';
    return 'low';
  }, []);

  const getActionFromType = useCallback((type: string): string => {
    if (type === 'MAX_VIOLATIONS_EXCEEDED') return 'terminated';
    if (type === 'FACE_MISSING_30_SECONDS') return 'forced_submit';
    if (type === 'CAMERA_OBSTRUCTED') return 'forced_submit';
    if (type === 'CAMERA_BLOCKED') return 'forced_submit';
    if (type === 'CAMERA_DISABLED') return 'forced_submit';
    return 'warning';
  }, []);

  const getClientInfo = useCallback(async () => {
    try {
      const response = await fetch('/api/client-info');
      const data = await response.json();
      return {
        ipAddress: data.ip || 'Unknown',
        deviceInfo: navigator.userAgent,
      };
    } catch {
      return {
        ipAddress: 'Unknown',
        deviceInfo: navigator.userAgent,
      };
    }
  }, []);

  const saveViolationToAPI = useCallback(
    async (violation: ProctoringViolation, isTermination = false) => {
      if (!saveToAPI || !studentId || !lecturerId) return;

      try {
        const clientInfo = await getClientInfo();

        const payload = {
          examId,
          examTitle: examTitle || 'Unknown Exam',
          studentId,
          studentName: studentName || 'Unknown Student',
          studentEmail: studentEmail || '',
          lecturerId,
          violationType: violation.type,
          description: violation.details,
          severity: getSeverityFromType(violation.type),
          actionTaken: isTermination ? 'terminated' : getActionFromType(violation.type),
          terminatedReason: isTermination ? violation.details : undefined,
          ipAddress: clientInfo.ipAddress,
          deviceInfo: clientInfo.deviceInfo,
        };

        await fetch('/api/lecturer/violations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        console.error('[Proctoring] Error saving violation:', error);
      }
    },
    [saveToAPI, studentId, lecturerId, getClientInfo, examId, examTitle, studentName, studentEmail, getSeverityFromType, getActionFromType]
  );

  const addViolation = useCallback(
    async (type: string, details: string) => {
      if (examSubmittedRef.current) return;

      const violation: ProctoringViolation = {
        type,
        timestamp: new Date(),
        details,
      };

      await saveViolationToAPI(violation);
      setViolations((prev) => [...prev, violation]);
      onViolation?.(violation);
    },
    [saveViolationToAPI, onViolation]
  );

  // Check for max violations
  useEffect(() => {
    if (violations.length >= maxViolations && !examSubmittedRef.current) {
      examSubmittedRef.current = true;
      void saveViolationToAPI(
        {
          type: 'MAX_VIOLATIONS_EXCEEDED',
          timestamp: new Date(),
          details: `Exceeded maximum allowed violations (${maxViolations})`,
        },
        true
      );
      onMaxViolations?.();
    }
  }, [violations, maxViolations, onMaxViolations, saveViolationToAPI]);

  // ============================================================
  // CAMERA MANAGEMENT
  // ============================================================

  const stopFaceDetection = useCallback(() => {
    console.log('[Proctoring] Stopping face detection...');
    faceDetectionRunningRef.current = false;

    if (faceDetectionIntervalRef.current) {
      clearInterval(faceDetectionIntervalRef.current);
      faceDetectionIntervalRef.current = null;
    }

    if (qualityCheckIntervalRef.current) {
      clearInterval(qualityCheckIntervalRef.current);
      qualityCheckIntervalRef.current = null;
    }

    faceMissingStartRef.current = null;
    setFaceMissingDuration(0);
  }, []);

  const stopCamera = useCallback(() => {
    console.log('[Proctoring] Stopping camera...');
    cameraActiveRef.current = false;
    stopFaceDetection();
    setIsInitializing(false);

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.stop();
        track.enabled = false;
      });
      streamRef.current = null;
    }

    const video = videoRef?.current;
    if (video) {
      try {
        video.pause();
        video.srcObject = null;
        video.load();
      } catch (error) {
        console.warn('[Proctoring] Error stopping video:', error);
      }
    }

    setCameraReady(false);
    setCameraError(null);
  }, [stopFaceDetection, videoRef]);

  const checkCameraPermission = useCallback(async (): Promise<CameraPermissionState> => {
    console.log('[Proctoring] Checking camera permission...');
    
    if (typeof window === 'undefined') {
      console.log('[Proctoring] Window is undefined');
      return 'unknown';
    }

    if (!window.isSecureContext) {
      console.warn('[Proctoring] Not in secure context');
      setCameraPermission('denied');
      return 'denied';
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      console.warn('[Proctoring] getUserMedia not available');
      setCameraPermission('unsupported');
      return 'unsupported';
    }

    try {
      // Check if we can access camera without requesting permission
      const devices = await navigator.mediaDevices.enumerateDevices();
      const hasCamera = devices.some(device => device.kind === 'videoinput');

      console.log('[Proctoring] Camera devices found:', hasCamera);

      if (!hasCamera) {
        setCameraPermission('unsupported');
        return 'unsupported';
      }

      // Check permission status if available
      if (navigator.permissions?.query) {
        try {
          const status = await navigator.permissions.query({
            name: 'camera' as PermissionName,
          });
          const state = status.state as CameraPermissionState;
          console.log('[Proctoring] Permission state:', state);
          setCameraPermission(state);

          status.onchange = () => {
            console.log('[Proctoring] Permission changed:', status.state);
            setCameraPermission(status.state as CameraPermissionState);
          };

          return state;
        } catch (err) {
          console.warn('[Proctoring] Permissions API query failed:', err);
          setCameraPermission('prompt');
          return 'prompt';
        }
      }

      setCameraPermission('prompt');
      return 'prompt';
    } catch (error) {
      console.warn('[Proctoring] Permission check failed:', error);
      setCameraPermission('unknown');
      return 'unknown';
    }
  }, []);

  const startFaceDetection = useCallback(() => {
    if (faceDetectionRunningRef.current || !cameraActiveRef.current) {
      console.log('[Proctoring] Face detection already running or camera inactive');
      return;
    }

    console.log('[Proctoring] Starting face detection...');
    faceDetectionRunningRef.current = true;
    faceMissingStartRef.current = null;

    // Face detection interval
    if (faceDetectionIntervalRef.current) {
      clearInterval(faceDetectionIntervalRef.current);
    }

    faceDetectionIntervalRef.current = setInterval(() => {
      if (!mountedRef.current || !cameraActiveRef.current || examSubmittedRef.current) {
        return;
      }

      const video = videoRef?.current;
      if (!video || video.readyState < 2 || video.paused || video.ended) {
        setFaceStatus('missing');
        if (!faceMissingStartRef.current) {
          faceMissingStartRef.current = Date.now();
        }
        setFaceMissingDuration((Date.now() - faceMissingStartRef.current) / 1000);
        return;
      }

      const canvas = canvasRef?.current;
      if (!canvas) {
        setFaceStatus('present');
        setFaceMissingDuration(0);
        faceMissingStartRef.current = null;
        return;
      }

      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Use smaller canvas for performance
        const width = Math.min(video.videoWidth || 320, 320);
        const height = Math.min(video.videoHeight || 240, 240);

        canvas.width = width;
        canvas.height = height;

        ctx.drawImage(video, 0, 0, width, height);

        // Analyze frame
        const imageData = ctx.getImageData(0, 0, width, height);
        const data = imageData.data;

        // Calculate brightness
        let totalBrightness = 0;
        let sampledPixels = 0;

        // Sample pixels for brightness
        const step = 20;
        for (let y = 0; y < height; y += step) {
          for (let x = 0; x < width; x += step) {
            const idx = (y * width + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const brightness = (r + g + b) / 3;
            totalBrightness += brightness;
            sampledPixels++;
          }
        }

        const avgBrightness = sampledPixels > 0 ? totalBrightness / sampledPixels : 128;

        // Detect obstruction and quality
        if (avgBrightness < 10) {
          setCameraQuality('blocked');
          setCameraObstructed(true);
          setObstructionStartTime((prev) => prev ?? Date.now());
          setFaceStatus('missing');
          
          if (!faceMissingStartRef.current) {
            faceMissingStartRef.current = Date.now();
          }
          setFaceMissingDuration((Date.now() - faceMissingStartRef.current) / 1000);
        } else if (avgBrightness < 60) {
          setCameraQuality('poor');
          setCameraObstructed(false);
          setObstructionStartTime(null);
          setFaceStatus('present');
          setFaceMissingDuration(0);
          faceMissingStartRef.current = null;
        } else {
          setCameraQuality('good');
          setCameraObstructed(false);
          setObstructionStartTime(null);
          setFaceStatus('present');
          setFaceMissingDuration(0);
          faceMissingStartRef.current = null;
        }

        // Store frame for quality checks
        lastFrameRef.current = imageData;
        frameCountRef.current++;

      } catch (error) {
        console.warn('[Proctoring] Frame analysis error:', error);
        setFaceStatus('missing');
        if (!faceMissingStartRef.current) {
          faceMissingStartRef.current = Date.now();
        }
        setFaceMissingDuration((Date.now() - faceMissingStartRef.current) / 1000);
      }
    }, faceDetectionInterval);

    // Quality check interval (less frequent)
    if (qualityCheckIntervalRef.current) {
      clearInterval(qualityCheckIntervalRef.current);
    }

    qualityCheckIntervalRef.current = setInterval(() => {
      if (!mountedRef.current || !cameraActiveRef.current) return;

      const video = videoRef?.current;
      if (!video) return;

      // Check if video is actually updating
      const hasMotion = frameCountRef.current > 10;
      frameCountRef.current = 0;

      if (!hasMotion && cameraQuality !== 'blocked') {
        // If no frame changes, might be frozen
        setCameraQuality('poor');
      }
    }, qualityCheckInterval);
  }, [videoRef, canvasRef, cameraQuality, faceDetectionInterval, qualityCheckInterval]);

  const initializeCamera = useCallback(async (): Promise<boolean> => {
    if (examSubmittedRef.current) {
      console.log('[Proctoring] Exam already submitted, skipping camera init');
      return false;
    }

    if (isInitializing) {
      console.log('[Proctoring] Already initializing camera');
      return false;
    }

    if (cameraActiveRef.current) {
      console.log('[Proctoring] Camera already active');
      return true;
    }

    const video = videoRef?.current;
    if (!video) {
      console.error('[Proctoring] Video element not ready');
      setCameraError('Video element not ready');
      return false;
    }

    console.log('[Proctoring] Initializing camera...');
    setIsInitializing(true);
    setCameraError(null);
    setFaceStatus('loading');

    try {
      // Check secure context
      if (!window.isSecureContext) {
        throw new Error('Camera requires HTTPS or localhost');
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera API not available');
      }

      // Check if we already have a live stream
      if (streamRef.current) {
        const tracks = streamRef.current.getTracks();
        if (tracks.length > 0 && tracks.some(t => t.readyState === 'live')) {
          console.log('[Proctoring] Reusing existing camera stream');
          cameraActiveRef.current = true;
          setCameraReady(true);
          setFaceStatus('present');
          setIsInitializing(false);
          startFaceDetection();
          return true;
        }
        // Clean up dead stream
        stopCamera();
      }

      // Request camera with constraints
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: 'user',
          width: { ideal: 640, min: 320 },
          height: { ideal: 480, min: 240 },
        },
        audio: false,
      };

      console.log('[Proctoring] Requesting camera with constraints:', constraints);
      const stream = await navigator.mediaDevices.getUserMedia(constraints);

      if (!mountedRef.current) {
        console.log('[Proctoring] Component unmounted during init');
        stream.getTracks().forEach((track) => track.stop());
        setIsInitializing(false);
        return false;
      }

      // Stop any existing stream
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }

      streamRef.current = stream;
      
      // Configure video element
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.srcObject = stream;

      // Wait for video to be ready
      console.log('[Proctoring] Waiting for video metadata...');
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Video playback timeout'));
        }, 10000);

        const onLoadedMetadata = () => {
          clearTimeout(timeout);
          video.removeEventListener('loadedmetadata', onLoadedMetadata);
          console.log('[Proctoring] Video metadata loaded');
          resolve();
        };

        if (video.readyState >= 1) {
          clearTimeout(timeout);
          console.log('[Proctoring] Video already ready');
          resolve();
        } else {
          video.addEventListener('loadedmetadata', onLoadedMetadata);
        }
      });

      // Play video
      console.log('[Proctoring] Playing video...');
      try {
        await video.play();
        console.log('[Proctoring] Video playing');
      } catch (playError) {
        console.warn('[Proctoring] Video play error:', playError);
        // Try to recover
        await new Promise(resolve => setTimeout(resolve, 100));
        await video.play();
      }

      cameraActiveRef.current = true;
      setCameraPermission('granted');
      setCameraReady(true);
      setCameraError(null);
      setFaceStatus('present');

      // Start face detection after a short delay
      console.log('[Proctoring] Scheduling face detection start...');
      setTimeout(() => {
        if (mountedRef.current && cameraActiveRef.current && !examSubmittedRef.current) {
          console.log('[Proctoring] Starting face detection');
          startFaceDetection();
        }
      }, 500);

      setIsInitializing(false);
      initAttemptRef.current = 0;
      console.log('[Proctoring] ✅ Camera initialization successful');
      return true;

    } catch (error: any) {
      console.error('[Proctoring] Camera initialization error:', error);

      let message = 'Unable to access camera.';

      if (error.message === 'Camera requires HTTPS or localhost') {
        message = 'Camera requires HTTPS or localhost. Please use a secure connection.';
      } else if (error.message === 'Camera API not available') {
        message = 'Camera API is not available in this browser.';
      } else if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
        message = 'Camera access was denied. Please allow camera access in your browser settings.';
        setCameraPermission('denied');
      } else if (error.name === 'NotReadableError') {
        message = 'Camera is already in use by another application. Please close other apps using the camera.';
      } else if (error.name === 'NotFoundError') {
        message = 'No camera device found. Please connect a camera.';
        setCameraPermission('unsupported');
      } else if (error.name === 'SecurityError') {
        message = 'Camera access blocked by browser security policy.';
      } else if (error.name === 'AbortError') {
        message = 'Camera startup interrupted. Please try again.';
      } else if (error.name === 'OverconstrainedError') {
        message = 'Camera constraints could not be satisfied. Please check your camera.';
      } else if (error.message === 'Video playback timeout') {
        message = 'Camera started but video playback timed out. Please try again.';
      }

      setCameraError(message);
      setCameraReady(false);
      setFaceStatus('missing');
      cameraActiveRef.current = false;
      setIsInitializing(false);

      // Try to recover if not max attempts
      initAttemptRef.current += 1;
      if (initAttemptRef.current < maxInitAttempts && !examSubmittedRef.current && mountedRef.current) {
        console.log(`[Proctoring] Auto-retry ${initAttemptRef.current}/${maxInitAttempts} in 2s...`);
        setTimeout(() => {
          if (mountedRef.current && !examSubmittedRef.current) {
            initializeCamera();
          }
        }, 2000);
      }

      return false;
    }
  }, [
    videoRef, 
    stopCamera, 
    startFaceDetection, 
    isInitializing,
    useFaceProctoring
  ]);

  const requestCameraAccess = useCallback(async () => {
    console.log('[Proctoring] 📹 Requesting camera access...');
    setCameraError(null);
    
    // Check if camera is already active
    if (cameraActiveRef.current && cameraReady) {
      console.log('[Proctoring] ✅ Camera already active');
      return true;
    }

    // Check permissions first
    const permission = await checkCameraPermission();
    console.log('[Proctoring] Permission state:', permission);
    
    if (permission === 'denied') {
      const msg = 'Camera access was denied. Please allow camera access in your browser settings and refresh.';
      setCameraError(msg);
      return false;
    }

    if (permission === 'unsupported') {
      const msg = 'No camera detected. Please connect a camera and refresh.';
      setCameraError(msg);
      return false;
    }

    // Initialize camera
    console.log('[Proctoring] Calling initializeCamera...');
    const result = await initializeCamera();
    console.log('[Proctoring] initializeCamera result:', result);
    return result;
  }, [checkCameraPermission, initializeCamera, cameraActiveRef, cameraReady]);

  const retryCamera = useCallback(async () => {
    console.log('[Proctoring] 🔄 Retrying camera...');
    stopCamera();
    
    // Reset initialization attempts
    initAttemptRef.current = 0;
    
    // Wait a moment before retrying
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    if (mountedRef.current && !examSubmittedRef.current) {
      return requestCameraAccess();
    }
    return false;
  }, [stopCamera, requestCameraAccess]);

  // ============================================================
  // EVENT LISTENERS
  // ============================================================

  // Tab visibility
  useEffect(() => {
    const handleVisibilityChange = () => {
      const active = !document.hidden;
      setIsTabActive(active);

      if (!active && cameraActiveRef.current) {
        console.warn('[Proctoring] Tab switched - violation detected');
        void addViolation('TAB_SWITCH', 'Student switched to another tab or window');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [addViolation]);

  // Fullscreen
  useEffect(() => {
    const handleFullscreenChange = () => {
      const fullscreenNow = !!document.fullscreenElement;
      setIsFullscreen(fullscreenNow);

      if (!fullscreenNow && useFaceProctoring && mountedRef.current && cameraActiveRef.current) {
        console.warn('[Proctoring] Fullscreen exited - violation detected');
        void addViolation('FULLSCREEN_EXIT', 'Student exited fullscreen mode');
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, [addViolation, useFaceProctoring]);

  // ============================================================
  // WARNING CHECKS
  // ============================================================

  // Face missing timeout
  useEffect(() => {
    if (
      useFaceProctoring &&
      !cameraObstructed &&
      faceStatus === 'missing' &&
      faceMissingDuration >= FACE_MISSING_THRESHOLD_SECONDS &&
      !examSubmittedRef.current &&
      cameraActiveRef.current
    ) {
      console.error('[Proctoring] ⚠️ Face missing for 30 seconds - auto-submitting');
      examSubmittedRef.current = true;
      void addViolation('FACE_MISSING_30_SECONDS', 'Face was not detected for 30 seconds');
      onMaxViolations?.();
    }
  }, [
    faceStatus,
    faceMissingDuration,
    cameraObstructed,
    useFaceProctoring,
    addViolation,
    onMaxViolations,
    cameraActiveRef,
  ]);

  // Camera obstruction timeout
  useEffect(() => {
    if (
      useFaceProctoring &&
      cameraObstructed &&
      obstructionStartTime &&
      !examSubmittedRef.current &&
      cameraActiveRef.current
    ) {
      const elapsed = (Date.now() - obstructionStartTime) / 1000;

      if (elapsed >= OBSTRUCTION_THRESHOLD_SECONDS) {
        console.error('[Proctoring] ⚠️ Camera blocked for 30 seconds - auto-submitting');
        examSubmittedRef.current = true;
        void addViolation('CAMERA_OBSTRUCTED', 'Camera was blocked for 30 seconds');
        onMaxViolations?.();
      }
    }
  }, [
    cameraObstructed,
    obstructionStartTime,
    useFaceProctoring,
    addViolation,
    onMaxViolations,
    cameraActiveRef,
  ]);

  // ============================================================
  // INITIALIZATION & CLEANUP
  // ============================================================

  useEffect(() => {
    mountedRef.current = true;
    console.log('[Proctoring] Hook mounted');

    // Check initial camera support
    if (useFaceProctoring) {
      console.log('[Proctoring] Face proctoring enabled, checking permissions...');
      checkCameraPermission();
    }

    return () => {
      console.log('[Proctoring] Hook unmounting, cleaning up...');
      mountedRef.current = false;
      stopCamera();
      stopFaceDetection();
    };
  }, [useFaceProctoring, checkCameraPermission, stopCamera, stopFaceDetection]);

  // Auto-initialize camera when proctoring is enabled
  useEffect(() => {
    if (!useFaceProctoring) {
      console.log('[Proctoring] Face proctoring disabled');
      stopCamera();
      setFaceStatus('disabled');
      setCameraError(null);
      return;
    }

    // Don't auto-start, let the page control when to start
    // This prevents the "permission denied" error on page load
    setFaceStatus('loading');
    setCameraError('Click "Enable Camera" to start proctoring');
    console.log('[Proctoring] Face proctoring enabled, waiting for user to start');

  }, [useFaceProctoring, stopCamera]);

  // ============================================================
  // PAUSE/RESUME
  // ============================================================

  const pauseProctoring = useCallback(() => {
    if (cameraActiveRef.current) {
      console.log('[Proctoring] ⏸️ Pausing proctoring');
      stopFaceDetection();
    }
  }, [stopFaceDetection]);

  const resumeProctoring = useCallback(() => {
    if (cameraActiveRef.current && useFaceProctoring && !examSubmittedRef.current) {
      console.log('[Proctoring] ▶️ Resuming proctoring');
      startFaceDetection();
    }
  }, [cameraActiveRef, useFaceProctoring, startFaceDetection]);

  // ============================================================
  // RETURN
  // ============================================================

  return {
    // State
    violationCount: violations.length,
    isFullscreen,
    isTabActive,
    faceStatus,
    faceMissingDuration,
    cameraQuality,
    cameraObstructed,
    obstructionStartTime,
    cameraReady,
    cameraError,
    cameraPermission,
    isInitializing,
    
    // Methods
    requestCameraAccess,
    retryCamera,
    stopCamera,
    pauseProctoring,
    resumeProctoring,
    startFaceDetection,
    stopFaceDetection,
  };
