'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import SecureExamEnvironment from '@/components/exam/SecureExamEnvironment';
import QuestionRenderer from '@/components/exam/QuestionRenderer';
import useExamProctoring from '@/hooks/useExamProctoring';
import { sampleExams } from '@/data/sampleExamsData';

// ============================================================
// CONSTANTS & CONFIGURATION
// ============================================================

const PROCTORING_CONFIG = {
  MAX_VIOLATIONS: 3,
  MAX_CAMERA_RETRIES: 3,
  FACE_MISSING_TIMEOUT: 30,
  OBSTRUCTION_TIMEOUT: 30,
  SAVE_INTERVAL: 30000,
  AUTO_SAVE_DEBOUNCE: 1000,
  CAMERA_STABILITY_CHECK: 1000,
  MIN_CAMERA_WIDTH: 640,
  MIN_CAMERA_HEIGHT: 480,
  FACE_DETECTION_INTERVAL: 500,
  QUALITY_CHECK_INTERVAL: 2000,
  VIDEO_READY_TIMEOUT: 5000,
  CAMERA_INIT_TIMEOUT: 15000,
};

const DEMO_CREDENTIALS = {
  emails: [
    'student@example.com',
    'admin@example.com',
    'lecturer@example.com',
    'demo@example.com',
    'test@example.com',
  ],
  names: [
    'Demo Student',
    'Test Student',
    'Demo User',
    'Student Demo',
    'jessie',
  ],
};

// ============================================================
// MAIN COMPONENT
// ============================================================

export default function TakeExamPage() {
  // --- Router & Navigation ---
  const { examId } = useParams<{ examId: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { data: session, status: sessionStatus } = useSession();

  const urlAttemptId = searchParams.get('attemptId');
  const forceDemoFromUrl = searchParams.get('demo') === 'true';

  // --- State ---
  const [examData, setExamData] = useState<any>(null);
  const [questions, setQuestions] = useState<any[]>([]);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [timeSpent, setTimeSpent] = useState(0);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const [isDemoStudent, setIsDemoStudent] = useState<boolean | null>(null);
  const [effectiveAttemptId, setEffectiveAttemptId] = useState<string | null>(null);

  // --- Camera & Proctoring State ---
  const [showCameraSetup, setShowCameraSetup] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [permissionState, setPermissionState] = useState<'prompt' | 'granted' | 'denied'>('prompt');
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamera, setSelectedCamera] = useState<string>('');
  const [isCameraSupported, setIsCameraSupported] = useState(true);
  const [cameraInitialized, setCameraInitialized] = useState(false);
  const [isCameraStarting, setIsCameraStarting] = useState(false);
  
  // --- Obstruction State ---
  const [obstructionCountdown, setObstructionCountdown] = useState(30);
  const [showObstructionModal, setShowObstructionModal] = useState(false);
  const [obstructionViolationLogged, setObstructionViolationLogged] = useState(false);

  // --- Refs ---
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const answersRef = useRef(answers);
  const hasChangesRef = useRef(hasChanges);
  const cameraRetryCountRef = useRef(0);
  const proctoringEnabledRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const examSubmittedRef = useRef(false);
  const isMountedRef = useRef(true);
  const videoReadyCheckRef = useRef<NodeJS.Timeout | null>(null);
  const obstructionIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const fullscreenAttemptsRef = useRef(0);
  const maxFullscreenAttempts = 3;
  const fullscreenEnforcedRef = useRef(false);

  // --- Refs for answers/changes tracking ---
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    hasChangesRef.current = hasChanges;
  }, [hasChanges]);

  // ============================================================
  // PROCTORING HOOK - MUST BE CALLED BEFORE USING ITS FUNCTIONS
  // ============================================================

  const proctoring = useExamProctoring({
    examId: examId as string,
    attemptId: effectiveAttemptId || '',
    maxViolations: PROCTORING_CONFIG.MAX_VIOLATIONS,
    onMaxViolations: () => {
      console.log('[Proctoring] 🚨 MAX VIOLATIONS REACHED! Closing exam...');
      handleSubmit(true, 'Maximum allowed violations exceeded (3)');
    },
    useFaceProctoring: cameraEnabled,
    videoRef,
    canvasRef,
    saveToAPI: !isDemoStudent,
    faceDetectionInterval: PROCTORING_CONFIG.FACE_DETECTION_INTERVAL,
    qualityCheckInterval: PROCTORING_CONFIG.QUALITY_CHECK_INTERVAL,
  });

  // Destructure AFTER the hook is called
  const {
    violationCount,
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
    requestCameraAccess,
    retryCamera: proctoringRetryCamera,
    stopCamera,
    pauseProctoring,
    resumeProctoring,
    startFaceDetection,
    stopFaceDetection,
  } = proctoring;

  // ============================================================
  // VIDEO ELEMENT MANAGEMENT
  // ============================================================

  // Wait for video element to be ready
  const waitForVideoElement = useCallback((): Promise<HTMLVideoElement> => {
    return new Promise((resolve, reject) => {
      // Check if video element already exists
      if (videoRef.current) {
        console.log('[Camera] ✅ Video element already available');
        resolve(videoRef.current);
        return;
      }

      console.log('[Camera] ⏳ Waiting for video element...');
      
      // Set a timeout
      const timeout = setTimeout(() => {
        reject(new Error('Video element timeout after 5 seconds'));
      }, PROCTORING_CONFIG.VIDEO_READY_TIMEOUT);

      // Check periodically
      videoReadyCheckRef.current = setInterval(() => {
        if (videoRef.current) {
          clearTimeout(timeout);
          if (videoReadyCheckRef.current) {
            clearInterval(videoReadyCheckRef.current);
            videoReadyCheckRef.current = null;
          }
          console.log('[Camera] ✅ Video element became available');
          resolve(videoRef.current);
        }
      }, 100);
    });
  }, []);

  // ============================================================
  // CAMERA MANAGEMENT
  // ============================================================

  // Check camera support and enumerate devices
  const checkCameraSupport = useCallback(async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        setIsCameraSupported(false);
        return false;
      }

      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices.filter(d => d.kind === 'videoinput');
      
      if (videoDevices.length === 0) {
        setIsCameraSupported(false);
        return false;
      }

      setCameraDevices(videoDevices);
      if (!selectedCamera && videoDevices.length > 0) {
        setSelectedCamera(videoDevices[0].deviceId);
      }
      setIsCameraSupported(true);
      return true;
    } catch (err) {
      console.error('[Camera] Support check failed:', err);
      setIsCameraSupported(false);
      return false;
    }
  }, [selectedCamera]);

  // Request camera permission
  const requestCameraPermission = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: PROCTORING_CONFIG.MIN_CAMERA_WIDTH },
          height: { ideal: PROCTORING_CONFIG.MIN_CAMERA_HEIGHT },
          facingMode: 'user',
        },
        audio: false,
      });

      stream.getTracks().forEach(track => track.stop());
      setPermissionState('granted');
      return true;
    } catch (err: any) {
      console.error('[Camera] Permission request failed:', err);
      
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        setPermissionState('denied');
      }
      return false;
    }
  }, []);

  // Handle camera enable with proper video element check
  const handleEnableCamera = useCallback(async () => {
    if (isCameraStarting) return;
    setIsCameraStarting(true);

    console.log('[Camera] 🎥 Starting camera setup...');
    
    try {
      // Check support first
      console.log('[Camera] Checking camera support...');
      const hasCamera = await checkCameraSupport();
      console.log('[Camera] Camera support:', hasCamera);
      
      if (!hasCamera) {
        alert('No camera detected. Please connect a camera and refresh.');
        setIsCameraStarting(false);
        return;
      }

      // Check permission state
      console.log('[Camera] Current permission state:', permissionState);

      // Request permission if needed
      if (permissionState === 'prompt') {
        console.log('[Camera] Requesting permission...');
        const granted = await requestCameraPermission();
        console.log('[Camera] Permission granted:', granted);
        if (!granted) {
          alert('Camera permission is required for this exam. Please allow camera access.');
          setIsCameraStarting(false);
          return;
        }
      }

      if (permissionState === 'denied') {
        console.warn('[Camera] Permission was previously denied');
        alert('Camera access was denied. Please allow camera access in your browser settings and refresh.');
        setIsCameraStarting(false);
        return;
      }

      // Wait for video element to be ready with timeout
      console.log('[Camera] Waiting for video element to be ready...');
      let videoElement: HTMLVideoElement | null = null;
      
      try {
        videoElement = await waitForVideoElement();
        console.log('[Camera] Video element is ready:', !!videoElement);
      } catch (err) {
        console.error('[Camera] Video element wait failed:', err);
        // Try one more time with a direct check
        if (videoRef.current) {
          videoElement = videoRef.current;
          console.log('[Camera] Video element found directly');
        } else {
          throw new Error('Video element is not available. Please refresh the page.');
        }
      }

      if (!videoElement) {
        throw new Error('Video element could not be initialized.');
      }

      // Enable camera and start proctoring
      setShowCameraSetup(false);
      setCameraEnabled(true);
      
      console.log('[Camera] Initializing camera through proctoring hook...');
      
      // Wait for the camera to initialize with a timeout
      const initPromise = requestCameraAccess();
      const timeoutPromise = new Promise<boolean>((resolve) => {
        setTimeout(() => {
          console.warn('[Camera] Camera initialization timeout after 15s');
          resolve(false);
        }, PROCTORING_CONFIG.CAMERA_INIT_TIMEOUT);
      });

      const success = await Promise.race([initPromise, timeoutPromise]);
      console.log('[Camera] Camera initialization result:', success);
      
      if (success) {
        console.log('[Camera] ✅ Camera initialized successfully!');
        setCameraInitialized(true);
        proctoringEnabledRef.current = true;
        
        // Try fullscreen after camera is initialized
        setTimeout(() => {
          enforceFullscreen();
        }, 1000);
      } else {
        const errorMsg = cameraError || 'Camera initialization timed out';
        console.error('[Camera] ❌ Camera initialization failed:', errorMsg);
        alert(`Failed to start camera: ${errorMsg}. Please check your camera and try again.`);
        setCameraEnabled(false);
        setShowCameraSetup(true);
      }
    } catch (err: any) {
      console.error('[Camera] Unexpected error in handleEnableCamera:', err);
      alert(`Error: ${err.message || 'Unknown error'}`);
      setCameraEnabled(false);
      setShowCameraSetup(true);
    } finally {
      setIsCameraStarting(false);
    }
  }, [
    checkCameraSupport, 
    permissionState, 
    requestCameraPermission, 
    requestCameraAccess, 
    cameraError,
    isCameraStarting,
    waitForVideoElement,
  ]);

  // Handle retry camera with better error handling
  const handleRetryCamera = useCallback(async () => {
    if (cameraRetryCountRef.current >= PROCTORING_CONFIG.MAX_CAMERA_RETRIES) {
      alert('Unable to start camera after multiple attempts. Please refresh the page.');
      return;
    }
    
    cameraRetryCountRef.current++;
    console.log(`[Camera] Retry attempt ${cameraRetryCountRef.current}/${PROCTORING_CONFIG.MAX_CAMERA_RETRIES}`);
    
    // Reset camera state before retry
    setCameraEnabled(false);
    setCameraInitialized(false);
    
    // Small delay before retry
    await new Promise(resolve => setTimeout(resolve, 500));
    
    const success = await proctoringRetryCamera();
    if (success) {
      setCameraEnabled(true);
      setCameraInitialized(true);
      cameraRetryCountRef.current = 0;
    } else {
      alert(`Camera retry failed: ${cameraError || 'Unknown error'}`);
    }
  }, [proctoringRetryCamera, cameraError]);

  // ============================================================
  // FULLSCREEN MANAGEMENT - FIXED
  // ============================================================

  const enforceFullscreen = useCallback(async () => {
    // Don't try if exam is submitted or if we've tried too many times
    if (examSubmittedRef.current) {
      return;
    }

    if (fullscreenAttemptsRef.current >= maxFullscreenAttempts) {
      console.log('[Fullscreen] ⚠️ Max attempts reached. Continuing without fullscreen.');
      return;
    }

    // Check if fullscreen is already active
    if (document.fullscreenElement) {
      fullscreenAttemptsRef.current = 0;
      fullscreenEnforcedRef.current = true;
      return;
    }

    // Check if we're in a secure context and have user gesture
    try {
      if (!document.fullscreenElement) {
        fullscreenAttemptsRef.current++;
        console.log(`[Fullscreen] Attempt ${fullscreenAttemptsRef.current}/${maxFullscreenAttempts}`);
        
        await document.documentElement.requestFullscreen();
        console.log('[Fullscreen] ✅ Fullscreen enforced');
        fullscreenAttemptsRef.current = 0;
        fullscreenEnforcedRef.current = true;
      }
    } catch (err: any) {
      console.warn('[Fullscreen] ⚠️ Fullscreen enforcement failed:', err?.message || err);
      
      // If we get a permission error, log it but don't block the exam
      if (err?.name === 'NotAllowedError' || err?.message?.includes('permission')) {
        console.warn('[Fullscreen] ⚠️ Fullscreen requires user interaction. Will try again on user click.');
        // We'll retry on user interaction
      }
      
      // If we've reached max attempts, stop trying
      if (fullscreenAttemptsRef.current >= maxFullscreenAttempts) {
        console.warn('[Fullscreen] ⚠️ Max fullscreen attempts reached. Continuing without fullscreen.');
      }
    }
  }, []);

  // Fullscreen enforcement with user interaction
  const handleUserInteraction = useCallback(() => {
    if (!document.fullscreenElement && !examSubmittedRef.current && !fullscreenEnforcedRef.current) {
      enforceFullscreen();
    }
  }, [enforceFullscreen]);

  // ============================================================
  // ANTI-CHEATING MEASURES
  // ============================================================

  // 1. Prevent Copy/Paste
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    const handleCopy = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      console.warn('[Anti-Cheat] 🚫 Copy attempt detected');
    };

    const handlePaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      console.warn('[Anti-Cheat] 🚫 Paste attempt detected');
    };

    const handleCut = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      console.warn('[Anti-Cheat] 🚫 Cut attempt detected');
    };

    document.addEventListener('copy', handleCopy);
    document.addEventListener('paste', handlePaste);
    document.addEventListener('cut', handleCut);

    return () => {
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('paste', handlePaste);
      document.removeEventListener('cut', handleCut);
    };
  }, [cameraEnabled, cameraInitialized]);

  // 2. Prevent Right-Click (Context Menu)
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      console.warn('[Anti-Cheat] 🚫 Right-click attempt detected');
    };

    document.addEventListener('contextmenu', handleContextMenu);
    return () => document.removeEventListener('contextmenu', handleContextMenu);
  }, [cameraEnabled, cameraInitialized]);

  // 3. Block Keyboard Shortcuts
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Block F12 (DevTools)
      if (e.key === 'F12') {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 F12 (DevTools) attempt detected');
        return;
      }

      // Block Ctrl+Shift+I (DevTools)
      if (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'i')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 DevTools shortcut attempt detected');
        return;
      }

      // Block Ctrl+Shift+J (DevTools Console)
      if (e.ctrlKey && e.shiftKey && (e.key === 'J' || e.key === 'j')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 DevTools Console shortcut attempt detected');
        return;
      }

      // Block Ctrl+U (View Source)
      if (e.ctrlKey && (e.key === 'U' || e.key === 'u')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 View source attempt detected');
        return;
      }

      // Block Ctrl+S (Save)
      if (e.ctrlKey && (e.key === 'S' || e.key === 's')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 Save attempt detected');
        return;
      }

      // Block Ctrl+P (Print)
      if (e.ctrlKey && (e.key === 'P' || e.key === 'p')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 Print attempt detected');
        return;
      }

      // Block Ctrl+A (Select All)
      if (e.ctrlKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 Select All attempt detected');
        return;
      }

      // Block Ctrl+W (Close Tab)
      if (e.ctrlKey && (e.key === 'W' || e.key === 'w')) {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 Close Tab attempt detected');
        return;
      }

      // Block Meta key shortcuts (Cmd+C, Cmd+V, etc.)
      if (e.metaKey) {
        if (['c', 'v', 'x', 'a', 's', 'p', 'w'].includes(e.key.toLowerCase())) {
          console.warn('[Anti-Cheat] 🚫 Meta shortcut detected');
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      // Block PrintScreen
      if (e.key === 'PrintScreen') {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 PrintScreen attempt detected');
        return;
      }
    };

    // Block keyup for PrintScreen (some browsers detect it there)
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        e.preventDefault();
        e.stopPropagation();
        console.warn('[Anti-Cheat] 🚫 PrintScreen attempt detected');
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, [cameraEnabled, cameraInitialized]);

  // 4. Fullscreen Enforcement with user interaction
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    // Reset fullscreen state when camera initializes
    fullscreenAttemptsRef.current = 0;
    fullscreenEnforcedRef.current = false;

    // Add user interaction listeners for fullscreen
    const interactionEvents = ['click', 'keydown', 'touchstart', 'mousedown'];
    interactionEvents.forEach(event => {
      document.addEventListener(event, handleUserInteraction);
    });

    // Initial fullscreen attempt (may be blocked by browser)
    const initialFullscreenTimeout = setTimeout(() => {
      if (!document.fullscreenElement && !examSubmittedRef.current) {
        enforceFullscreen();
      }
    }, 2000);

    // Fullscreen change monitoring
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && !examSubmittedRef.current) {
        console.warn('[Anti-Cheat] 🚫 Fullscreen exited - violation detected');
        // Try to re-enter fullscreen on next user interaction
        fullscreenEnforcedRef.current = false;
        setTimeout(() => {
          if (!document.fullscreenElement && !examSubmittedRef.current) {
            enforceFullscreen();
          }
        }, 500);
      } else if (document.fullscreenElement) {
        fullscreenEnforcedRef.current = true;
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    
    return () => {
      clearTimeout(initialFullscreenTimeout);
      interactionEvents.forEach(event => {
        document.removeEventListener(event, handleUserInteraction);
      });
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, [cameraEnabled, cameraInitialized, enforceFullscreen, handleUserInteraction]);

  // 5. Window Blur/Focus (Tab switching)
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    const handleBlur = () => {
      console.warn('[Anti-Cheat] 🚫 Window lost focus - possible tab switch');
    };

    const handleFocus = () => {
      console.log('[Anti-Cheat] ✅ Window gained focus');
      // Try to restore fullscreen when window regains focus
      if (!document.fullscreenElement && !examSubmittedRef.current) {
        setTimeout(() => enforceFullscreen(), 300);
      }
    };

    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [cameraEnabled, cameraInitialized, enforceFullscreen]);

  // 6. Prevent screenshot using visibility API
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        console.warn('[Anti-Cheat] 🚫 Page hidden - possible screenshot/recording detected');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [cameraEnabled, cameraInitialized]);

  // ============================================================
  // EXAM LOGIC
  // ============================================================

  const handleSaveProgress = useCallback(async (showToast = true) => {
    if (!hasChangesRef.current) return;

    if (isDemoStudent) {
      const now = new Date().toLocaleTimeString();
      setLastSaved(now);
      setHasChanges(false);
      if (showToast) alert(`Progress saved at ${now}`);
      return;
    }

    try {
      const res = await fetch(`/api/exams/${examId}/attempt/${effectiveAttemptId}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: answersRef.current }),
      });
      
      if (!res.ok) throw new Error('Save failed');
      
      const now = new Date().toLocaleTimeString();
      setLastSaved(now);
      setHasChanges(false);
      if (showToast) alert(`Progress saved at ${now}`);
    } catch (err: any) {
      if (showToast) alert(`Failed to save: ${err.message}`);
    }
  }, [isDemoStudent, examId, effectiveAttemptId]);

  const calculateDemoScore = useCallback(() => {
    let score = 0;
    let total = 0;
    
    questions.forEach((q: any) => {
      const points = q.points || 1;
      total += points;
      const userAns = answers[q.id];
      if (userAns == null) return;

      if (q.type === 'mcq' || q.type === 'boolean') {
        if (userAns === q.correctAnswer) score += points;
      } else if (q.type === 'short') {
        if (typeof userAns !== 'string') return;
        const userText = userAns.trim();
        const correct = String(q.correctAnswer ?? '').trim();
        if (q.caseSensitive ? userText === correct : userText.toLowerCase() === correct.toLowerCase()) {
          score += points;
        }
      } else if (q.type === 'explain' && Array.isArray(q.keywords) && q.keywords.length > 0) {
        if (typeof userAns !== 'string') return;
        const text = userAns.toLowerCase();
        let matched = 0;
        q.keywords.forEach((kw: string) => {
          if (text.includes(kw.trim().toLowerCase())) matched++;
        });
        const pct = (matched / q.keywords.length) * 100;
        if (pct >= 60) score += points;
        else if (pct >= 30) score += points * 0.5;
      }
    });
    
    return { score, total };
  }, [questions, answers]);

  const handleSubmit = useCallback(async (auto = false, reason = '') => {
    if (isSubmitting || examSubmittedRef.current) return;
    if (!auto && !window.confirm('Are you sure you want to submit? This cannot be undone.')) return;

    console.log(`[Exam] 📝 Submitting exam... Auto: ${auto}, Reason: ${reason}`);
    examSubmittedRef.current = true;
    setIsSubmitting(true);
    let redirectUrl = `/student/results?examId=${examId}&attemptId=${effectiveAttemptId}&submitted=true`;

    // Stop proctoring - safely handle if functions are not available
    try {
      if (typeof stopFaceDetection === 'function') {
        stopFaceDetection();
      }
      if (typeof stopCamera === 'function') {
        stopCamera();
      }
    } catch (err) {
      console.warn('[Proctoring] Cleanup error:', err);
    }

    try {
      if (isDemoStudent) {
        const { score, total } = calculateDemoScore();
        const pct = total > 0 ? (score / total) * 100 : 0;
        const passingThreshold = (examData?.passingMarks / examData?.totalMarks) * 100 || 50;
        const passed = pct >= passingThreshold;
        redirectUrl += `&demo=true&score=${score}&total=${total}&passed=${passed}`;
        
        alert(
          `Demo Exam Submitted\n\nScore: ${score}/${total} (${pct.toFixed(1)}%)\nStatus: ${passed ? 'PASSED' : 'FAILED'}\n\nRedirecting...`
        );
      } else {
        const res = await fetch(`/api/exams/${examId}/attempt/${effectiveAttemptId}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            answers: answersRef.current,
            timeSpent,
            autoSubmitted: auto,
            terminationReason: reason || (auto ? 'Auto-submitted by system' : 'Manual submission'),
            proctoringData: {
              violationCount,
              faceMissingDuration,
              cameraQuality,
              cameraObstructed,
            },
          }),
        });
        
        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || 'Submission failed');
        }
        
        alert('Exam submitted successfully.\nRedirecting to results page...');
      }

      if (document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
      
      router.replace(redirectUrl);
    } catch (err: any) {
      alert(`Submission failed: ${err.message || 'Unknown error'}`);
      setIsSubmitting(false);
      examSubmittedRef.current = false;
      
      // Resume proctoring if submission failed
      if (cameraEnabled && typeof startFaceDetection === 'function') {
        startFaceDetection();
      }
    }
  }, [
    isSubmitting,
    isDemoStudent,
    calculateDemoScore,
    examData,
    examId,
    effectiveAttemptId,
    timeSpent,
    router,
    stopFaceDetection,
    stopCamera,
    startFaceDetection,
    cameraEnabled,
    violationCount,
    faceMissingDuration,
    cameraQuality,
    cameraObstructed,
  ]);

  // ============================================================
  // OBSTRUCTION HANDLING
  // ============================================================

  // Handle obstruction detection
  useEffect(() => {
    if (!cameraEnabled || !cameraInitialized) {
      setShowObstructionModal(false);
      setObstructionCountdown(30);
      setObstructionViolationLogged(false);
      if (obstructionIntervalRef.current) {
        clearInterval(obstructionIntervalRef.current);
        obstructionIntervalRef.current = null;
      }
      return;
    }

    if (cameraObstructed) {
      console.log('[Obstruction] 🚫 Camera blocked detected!');
      setShowObstructionModal(true);
      setObstructionCountdown(30);
      
      // Log violation once
      if (!obstructionViolationLogged) {
        setObstructionViolationLogged(true);
      }

      // Start countdown timer
      if (obstructionIntervalRef.current) {
        clearInterval(obstructionIntervalRef.current);
      }

      obstructionIntervalRef.current = setInterval(() => {
        setObstructionCountdown((prev) => {
          const newCount = prev - 1;
          console.log(`[Obstruction] ⏱️ Countdown: ${newCount}s`);
          
          if (newCount <= 0) {
            console.log('[Obstruction] ⏰ Time expired! Closing page...');
            clearInterval(obstructionIntervalRef.current!);
            obstructionIntervalRef.current = null;
            
            alert('Camera was blocked for 30 seconds. The exam will now be submitted.');
            handleSubmit(true, 'Camera blocked for 30 seconds');
            
            router.push(`/student/results?examId=${examId}&attemptId=${effectiveAttemptId}&submitted=true&terminated=blocked`);
            return 0;
          }
          return newCount;
        });
      }, 1000);
    } else {
      console.log('[Obstruction] ✅ Camera unblocked!');
      setShowObstructionModal(false);
      setObstructionCountdown(30);
      setObstructionViolationLogged(false);
      
      if (obstructionIntervalRef.current) {
        clearInterval(obstructionIntervalRef.current);
        obstructionIntervalRef.current = null;
      }
    }

    return () => {
      if (obstructionIntervalRef.current) {
        clearInterval(obstructionIntervalRef.current);
        obstructionIntervalRef.current = null;
      }
    };
  }, [cameraObstructed, cameraEnabled, cameraInitialized, handleSubmit, examId, effectiveAttemptId, router]);

  // ============================================================
  // EFFECTS
  // ============================================================

  // Check camera support on mount
  useEffect(() => {
    isMountedRef.current = true;
    checkCameraSupport();
    
    return () => {
      isMountedRef.current = false;
      if (videoReadyCheckRef.current) {
        clearInterval(videoReadyCheckRef.current);
        videoReadyCheckRef.current = null;
      }
      if (obstructionIntervalRef.current) {
        clearInterval(obstructionIntervalRef.current);
        obstructionIntervalRef.current = null;
      }
    };
  }, [checkCameraSupport]);

  // Determine if demo student
  useEffect(() => {
    if (sessionStatus === 'loading') return;

    const demoDetected =
      forceDemoFromUrl ||
      !urlAttemptId ||
      process.env.NODE_ENV === 'development' ||
      (session?.user &&
        (DEMO_CREDENTIALS.emails.some((e) => (session.user.email || '').toLowerCase().includes(e.toLowerCase())) ||
          DEMO_CREDENTIALS.names.some((n) => (session.user.name || '').toLowerCase().includes(n.toLowerCase())) ||
          (session.user.email || '').toLowerCase().includes('demo') ||
          (session.user.name || '').toLowerCase().includes('demo')));

    setIsDemoStudent(demoDetected);

    if (!urlAttemptId && demoDetected) {
      const mockId = `demo-attempt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setEffectiveAttemptId(mockId);
    } else {
      setEffectiveAttemptId(urlAttemptId);
    }
  }, [session, sessionStatus, urlAttemptId, forceDemoFromUrl]);

  // Timer
  useEffect(() => {
    if (!effectiveAttemptId || !examData || examData.status !== 'IN_PROGRESS') return;
    const timer = setInterval(() => setTimeSpent((prev) => prev + 1), 1000);
    return () => clearInterval(timer);
  }, [effectiveAttemptId, examData]);

  // Auto-save on answer change
  useEffect(() => {
    if (!effectiveAttemptId || !examData || examData.status !== 'IN_PROGRESS') return;
    if (hasChangesRef.current) {
      const timer = setTimeout(() => {
        handleSaveProgress(false);
      }, PROCTORING_CONFIG.AUTO_SAVE_DEBOUNCE);
      return () => clearTimeout(timer);
    }
  }, [answers, effectiveAttemptId, examData, handleSaveProgress]);

  // Periodic auto-save
  useEffect(() => {
    if (!effectiveAttemptId || !examData || examData.status !== 'IN_PROGRESS') return;
    const interval = setInterval(() => {
      if (hasChangesRef.current) {
        handleSaveProgress(false);
      }
    }, PROCTORING_CONFIG.SAVE_INTERVAL);
    return () => clearInterval(interval);
  }, [effectiveAttemptId, examData, handleSaveProgress]);

  // Load exam data
  useEffect(() => {
    if (sessionStatus === 'loading' || isDemoStudent === null || !effectiveAttemptId || !examId) return;

    const loadExam = async () => {
      setLoading(true);
      setError('');

      try {
        if (isDemoStudent) {
          const sampleExam = sampleExams[examId];
          if (!sampleExam) throw new Error(`Demo exam "${examId}" not found`);
          setExamData({
            ...sampleExam,
            lecturerName: 'Demo Lecturer',
            status: 'IN_PROGRESS',
            instructions: sampleExam.instructions?.join('\n') || '',
            isDemo: true,
          });
          setQuestions(sampleExam.questions || []);
          setAnswers({});
          setTimeSpent(0);
        } else {
          if (!session) throw new Error('Authentication required');
          const res = await fetch(`/api/exams/${examId}/attempt/${effectiveAttemptId}`, {
            credentials: 'include',
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || `HTTP ${res.status}`);
          }
          const data = await res.json();
          if (!data.success || !data.exam) throw new Error(data.error || 'Invalid response');
          setExamData(data.exam);
          setQuestions(data.exam.questions || []);
          setAnswers(data.answers || {});
          setTimeSpent(data.attempt?.timeSpent || 0);
        }
      } catch (err: any) {
        setError(err.message || 'Failed to load exam');
      } finally {
        setLoading(false);
      }
    };

    loadExam();
  }, [examId, effectiveAttemptId, session, sessionStatus, isDemoStudent]);

  // ============================================================
  // HELPERS
  // ============================================================

  const handleAnswerChange = useCallback((questionId: string, value: any) => {
    setAnswers((prev) => {
      if (prev[questionId] === value) return prev;
      return { ...prev, [questionId]: value };
    });
    setHasChanges(true);
  }, []);

  const formatTime = (seconds: number) => {
    const h = Math.floor(seconds / 3600).toString().padStart(2, '0');
    const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const timeRemaining = examData?.duration ? Math.max(0, examData.duration * 60 - timeSpent) : 0;
  
  const obstructionRemaining = obstructionStartTime
    ? Math.max(0, PROCTORING_CONFIG.OBSTRUCTION_TIMEOUT - (Date.now() - obstructionStartTime) / 1000)
    : 0;
    
  const faceRemaining = faceMissingDuration > 0 && !cameraObstructed
    ? Math.max(0, PROCTORING_CONFIG.FACE_MISSING_TIMEOUT - faceMissingDuration)
    : 0;

  // ============================================================
  // RENDER
  // ============================================================

  // Loading state
  if (sessionStatus === 'loading' || isDemoStudent === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-50">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-16 w-16 border-4 border-blue-600 border-t-transparent"></div>
          <p className="mt-6 text-xl font-medium text-gray-700">Authenticating...</p>
          <p className="mt-2 text-sm text-gray-500">Please wait while we verify your credentials</p>
        </div>
      </div>
    );
  }

  // Camera setup screen
  if (showCameraSetup) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-50 p-6">
        {/* Hidden video element for camera setup screen */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{ display: 'none' }}
        />
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        <div className="max-w-lg w-full bg-white rounded-2xl shadow-2xl p-8">
          <div className="text-center mb-8">
            <div className="w-20 h-20 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-10 h-10 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-gray-900">Camera Setup Required</h2>
            <p className="text-gray-600 mt-2">
              This exam requires camera access for secure proctoring.
            </p>
          </div>

          {permissionState === 'denied' && (
            <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg">
              <div className="flex items-center gap-3">
                <span className="text-red-600 text-2xl">⚠️</span>
                <div>
                  <p className="font-semibold text-red-800">Camera Access Denied</p>
                  <p className="text-sm text-red-700">
                    Please allow camera access in your browser settings:
                  </p>
                  <ul className="text-xs text-red-600 mt-2 list-disc list-inside">
                    <li>Click the camera icon in your address bar</li>
                    <li>Select "Allow" for this site</li>
                    <li>Refresh the page</li>
                  </ul>
                </div>
              </div>
            </div>
          )}

          {!isCameraSupported && (
            <div className="mb-6 p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
              <div className="flex items-center gap-3">
                <span className="text-yellow-600 text-2xl">📷</span>
                <div>
                  <p className="font-semibold text-yellow-800">No Camera Detected</p>
                  <p className="text-sm text-yellow-700">
                    Please connect a camera to continue with the exam.
                  </p>
                </div>
              </div>
            </div>
          )}

          {isCameraSupported && cameraDevices.length > 1 && (
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Select Camera
              </label>
              <select
                value={selectedCamera}
                onChange={(e) => setSelectedCamera(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                {cameraDevices.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Camera ${cameraDevices.indexOf(device) + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="mb-8 p-4 bg-gray-50 rounded-lg text-sm text-gray-600">
            <p className="font-medium mb-2">🔒 Security Requirements:</p>
            <ul className="space-y-1 list-disc list-inside">
              <li>Good lighting for face detection</li>
              <li>Camera must remain unobstructed</li>
              <li>Stay in frame throughout the exam</li>
              <li>Maximum {PROCTORING_CONFIG.MAX_VIOLATIONS} violations allowed</li>
              <li>Copy, Paste, and Cut are disabled</li>
              <li>Right-click is disabled</li>
              <li>Fullscreen is required</li>
              <li>All keyboard shortcuts are blocked</li>
            </ul>
          </div>

          <button
            onClick={handleEnableCamera}
            disabled={!isCameraSupported || permissionState === 'denied' || isInitializing || isCameraStarting}
            className="w-full py-4 bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-xl font-medium hover:from-blue-700 hover:to-blue-800 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-lg hover:shadow-xl"
          >
            {(isInitializing || isCameraStarting) ? (
              <span className="flex items-center justify-center gap-2">
                <span className="inline-block animate-spin rounded-full h-5 w-5 border-2 border-white border-t-transparent"></span>
                Starting Camera...
              </span>
            ) : !isCameraSupported 
              ? 'No Camera Detected' 
              : permissionState === 'denied'
              ? 'Camera Access Required'
              : 'Enable Camera & Start Exam'}
          </button>

          {/* Development skip button */}
          {process.env.NODE_ENV === 'development' && (
            <button
              onClick={() => {
                setShowCameraSetup(false);
                setCameraEnabled(false);
                setCameraInitialized(false);
              }}
              className="w-full mt-2 py-2 text-xs text-gray-500 hover:text-gray-700 underline"
            >
              ⏭️ Skip Camera (Development Only)
            </button>
          )}

          <button
            onClick={() => router.back()}
            className="w-full mt-3 py-2 text-gray-600 hover:text-gray-800 text-sm"
          >
            ← Go Back
          </button>
        </div>
      </div>
    );
  }

  // Loading exam data
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-50">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-16 w-16 border-4 border-blue-600 border-t-transparent"></div>
          <p className="mt-6 text-xl font-medium text-gray-700">Loading Exam...</p>
          {isDemoStudent && (
            <p className="mt-2 text-sm text-purple-600 font-medium">✨ Demo Mode Active</p>
          )}
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-gradient-to-br from-red-50 to-red-100">
        <div className="max-w-lg w-full bg-white rounded-2xl shadow-2xl p-8 text-center">
          <div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <span className="text-4xl">❌</span>
          </div>
          <h2 className="text-2xl font-bold text-red-800 mb-4">Error Loading Exam</h2>
          <p className="text-red-700 mb-6">{error}</p>
          <button
            onClick={() => router.back()}
            className="px-8 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  // Main exam interface
  return (
    <SecureExamEnvironment
      attemptId={effectiveAttemptId || ''}
      examId={examId as string}
      durationSeconds={examData?.duration * 60 || 3600}
      onAutoSubmit={(reason) => handleSubmit(true, reason)}
      violationCount={violationCount}
      isTabActive={isTabActive}
    >
      <canvas ref={canvasRef} style={{ display: 'none' }} />

      {/* ============================================================
          CAMERA FEED OVERLAY
          ============================================================ */}
      <div
        className={`fixed top-4 left-4 z-50 bg-black rounded-xl overflow-hidden shadow-2xl border-2 transition-all ${
          cameraEnabled && cameraInitialized ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        style={{ 
          width: '260px', 
          height: '195px',
          borderColor: cameraReady ? 'rgba(59, 130, 246, 0.8)' : 'rgba(239, 68, 68, 0.8)'
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
          style={{ transform: 'scaleX(-1)' }}
        />

        {/* Loading overlay */}
        {!cameraReady && !cameraError && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80">
            <div className="text-white text-center">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-3 border-blue-500 border-t-transparent mb-2"></div>
              <p className="text-xs">Starting camera...</p>
            </div>
          </div>
        )}

        {/* Error overlay */}
        {cameraError && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-3">
            <div className="text-white text-center">
              <p className="text-red-400 font-bold text-sm mb-1">⚠️ Camera Error</p>
              <p className="text-xs text-gray-300">{cameraError.split('\n')[0]}</p>
              <button
                onClick={handleRetryCamera}
                className="mt-3 px-4 py-1.5 bg-blue-600 text-white text-xs rounded-lg hover:bg-blue-700 transition-colors"
              >
                Retry ({cameraRetryCountRef.current}/{PROCTORING_CONFIG.MAX_CAMERA_RETRIES})
              </button>
            </div>
          </div>
        )}

        {/* Status indicators */}
        {cameraReady && (
          <>
            <div className="absolute top-2 left-2 flex items-center gap-1.5 z-10">
              <div
                className={`w-2.5 h-2.5 rounded-full ${
                  cameraQuality === 'good'
                    ? 'bg-green-500 animate-pulse'
                    : cameraQuality === 'poor'
                    ? 'bg-yellow-500'
                    : 'bg-red-500 animate-pulse'
                }`}
              />
              <span className="text-[10px] text-white bg-black/60 px-1.5 py-0.5 rounded">
                {cameraQuality === 'good' ? '✓ GOOD' : cameraQuality === 'poor' ? '⚠ POOR' : '✗ BLOCKED'}
              </span>
            </div>

            <div className="absolute top-2 right-2 z-10">
              <span className="text-[10px] text-white bg-black/60 px-1.5 py-0.5 rounded">
                {cameraReady ? '● LIVE' : '○ OFF'}
              </span>
            </div>

            {faceStatus === 'present' && cameraQuality === 'good' && !cameraObstructed && (
              <div className="absolute bottom-2 left-2 right-2 bg-black/70 text-white text-[10px] text-center rounded py-1 px-2">
                ✓ Face Detected
              </div>
            )}
          </>
        )}

        {/* Obstruction overlay */}
        {cameraObstructed && (
          <div className="absolute inset-0 bg-red-600/60 flex items-center justify-center">
            <div className="bg-black/90 text-white text-sm font-bold px-3 py-1.5 rounded-lg">
              🚫 BLOCKED
            </div>
          </div>
        )}
      </div>

      {/* ============================================================
          OBSTRUCTION MODAL - Full Screen Overlay
          ============================================================ */}
      {showObstructionModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-300">
          <div className="max-w-md w-full bg-white rounded-2xl shadow-2xl p-8 text-center animate-in zoom-in-95 duration-300">
            <div className="text-6xl mb-4 animate-pulse">🚫</div>
            <h2 className="text-2xl font-bold text-red-600 mb-2">Camera Blocked!</h2>
            <p className="text-gray-700 mb-4">
              Your camera has been blocked or covered. Please unblock your camera immediately.
            </p>
            <div className="bg-red-50 border border-red-200 rounded-xl p-4 mb-4">
              <p className="text-sm text-red-700">
                <span className="font-bold">⚠️ Warning:</span> The exam will be automatically submitted if the camera remains blocked.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 mb-6">
              <span className="text-4xl font-bold text-red-600 font-mono">
                {String(obstructionCountdown).padStart(2, '0')}
              </span>
              <span className="text-gray-600 text-sm">seconds remaining</span>
            </div>
            <div className="w-full bg-gray-200 rounded-full h-2.5 mb-4">
              <div
                className="bg-red-600 h-2.5 rounded-full transition-all duration-1000"
                style={{ width: `${(obstructionCountdown / 30) * 100}%` }}
              />
            </div>
            <button
              onClick={() => {
                // Try to retry camera
                handleRetryCamera();
              }}
              className="w-full py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors shadow-lg"
            >
              🔄 Retry Camera
            </button>
            <p className="text-xs text-gray-500 mt-3">
              Please ensure your camera is not covered and has proper lighting
            </p>
          </div>
        </div>
      )}

      {/* ============================================================
          WARNING OVERLAYS
          ============================================================ */}
      
      {/* Camera Obstructed Warning - Small notification */}
      {cameraEnabled && cameraInitialized && cameraObstructed && !showObstructionModal && (
        <div className="fixed top-28 left-4 z-50 bg-gradient-to-r from-red-600 to-red-700 text-white px-5 py-4 rounded-xl shadow-2xl animate-pulse border-2 border-red-400">
          <div className="flex items-center gap-4">
            <div className="text-4xl">🚫</div>
            <div>
              <p className="font-bold text-lg">CAMERA BLOCKED!</p>
              <p className="text-sm opacity-90">Please unblock immediately</p>
              <p className="text-3xl font-mono font-bold mt-1">{Math.ceil(obstructionRemaining)}s</p>
              <p className="text-xs opacity-75">Exam will auto-submit when timer reaches 0</p>
            </div>
          </div>
        </div>
      )}

      {/* Poor Quality Warning */}
      {cameraEnabled && cameraInitialized && !cameraObstructed && cameraQuality === 'poor' && (
        <div className="fixed top-28 left-4 z-50 bg-gradient-to-r from-yellow-500 to-orange-500 text-white px-5 py-3 rounded-xl shadow-2xl border-2 border-yellow-400">
          <div className="flex items-center gap-3">
            <div className="text-2xl">💡</div>
            <div>
              <p className="font-bold text-sm">Poor Camera Quality</p>
              <p className="text-xs opacity-90">Please improve lighting or clean lens</p>
            </div>
          </div>
        </div>
      )}

      {/* Face Missing Warning */}
      {cameraEnabled && cameraInitialized && !cameraObstructed && faceStatus === 'missing' && faceMissingDuration > 0 && (
        <div className="fixed top-28 left-4 z-50 bg-gradient-to-r from-orange-500 to-red-500 text-white px-5 py-3 rounded-xl shadow-2xl animate-pulse border-2 border-orange-400">
          <div className="flex items-center gap-3">
            <div className="text-2xl">⚠️</div>
            <div>
              <p className="font-bold text-sm">No Face Detected!</p>
              <p className="text-xs opacity-90">Auto-submit in {Math.ceil(faceRemaining)}s</p>
            </div>
          </div>
        </div>
      )}

      {/* Status Badge */}
      {cameraEnabled && cameraInitialized && faceStatus === 'present' && cameraReady && cameraQuality === 'good' && !cameraObstructed && (
        <div className="fixed top-4 right-4 z-50 bg-green-600/90 backdrop-blur-sm text-white px-4 py-2 rounded-xl text-sm shadow-lg border border-green-400/50">
          <div className="flex items-center gap-2">
            <div className="w-2.5 h-2.5 rounded-full bg-green-400 animate-pulse"></div>
            <span>Proctoring Active</span>
          </div>
        </div>
      )}

      {/* ============================================================
          EXAM CONTENT
          ============================================================ */}
      
      <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-20 pb-32">
        {/* Exam Header */}
        <div className="bg-white rounded-2xl shadow-xl p-6 mb-8 border border-gray-100">
          <div className="flex flex-col sm:flex-row justify-between items-start gap-4">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">{examData?.title}</h1>
                {isDemoStudent && (
                  <span className="px-3 py-1 bg-gradient-to-r from-purple-100 to-purple-200 text-purple-700 rounded-full text-sm font-medium border border-purple-300">
                    ✨ DEMO
                  </span>
                )}
                {examData?.status === 'IN_PROGRESS' && (
                  <span className="px-3 py-1 bg-green-100 text-green-700 rounded-full text-sm font-medium border border-green-300">
                    ● In Progress
                  </span>
                )}
              </div>
              <p className="text-gray-600 mt-1">
                {examData?.courseCode} • {examData?.courseName}
              </p>
              <p className="text-sm text-gray-500 mt-1">
                Questions: {questions.length} • Total Marks: {examData?.totalMarks || 0}
              </p>
            </div>
            <div className="text-right">
              <div className="text-4xl font-mono font-bold text-blue-700">
                {formatTime(timeRemaining)}
              </div>
              <div className="text-sm text-gray-500">Time Remaining</div>
            </div>
          </div>

          {/* Status Bar */}
          <div className="mt-4 p-3 bg-gray-50 border border-gray-200 rounded-xl text-sm flex flex-wrap gap-4 items-center">
            <span className="flex items-center gap-1">
              Violations:
              <strong className={`font-bold ${violationCount >= PROCTORING_CONFIG.MAX_VIOLATIONS ? 'text-red-600 animate-pulse' : violationCount >= 2 ? 'text-yellow-600' : 'text-gray-700'}`}>
                {violationCount}/{PROCTORING_CONFIG.MAX_VIOLATIONS}
              </strong>
              {violationCount >= PROCTORING_CONFIG.MAX_VIOLATIONS && (
                <span className="text-red-600 text-xs ml-1 font-bold">⚠️ EXAM WILL CLOSE</span>
              )}
            </span>
            
            {cameraEnabled && cameraInitialized && (
              <>
                {cameraReady && cameraQuality === 'good' && !cameraObstructed && (
                  <span className="text-green-600 flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></span>
                    Camera OK
                  </span>
                )}
                {cameraReady && cameraQuality === 'poor' && !cameraObstructed && (
                  <span className="text-yellow-600">⚠️ Low Quality</span>
                )}
                {cameraObstructed && (
                  <span className="text-red-600 font-bold animate-pulse">
                    🚫 BLOCKED: {Math.ceil(obstructionRemaining)}s
                  </span>
                )}
                {!cameraObstructed && faceStatus === 'missing' && faceMissingDuration > 0 && (
                  <span className="text-orange-600">⚠️ No face: {Math.ceil(faceRemaining)}s</span>
                )}
                {cameraError && <span className="text-red-600">⚠️ Camera unavailable</span>}
              </>
            )}
            
            <span className="ml-auto text-gray-500 text-xs">
              {hasChanges && '• Unsaved changes'}
              {lastSaved && `• Last saved: ${lastSaved}`}
            </span>
          </div>
        </div>

        {/* Questions */}
        <div className="space-y-6 mb-28">
          {questions.map((q: any, index: number) => (
            <div 
              key={`${q.id}-${index}`} 
              className={`bg-white border rounded-2xl p-6 shadow-lg transition-all ${
                answers[q.id] != null ? 'border-green-300' : 'border-gray-200'
              }`}
            >
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">
                    Question {index + 1}
                  </h3>
                  <span className="text-sm text-gray-500">
                    {q.type === 'mcq'
                      ? 'Multiple Choice'
                      : q.type === 'boolean'
                      ? 'True/False'
                      : q.type === 'short'
                      ? 'Short Answer'
                      : 'Explanation'}
                    {q.points && ` • ${q.points} marks`}
                  </span>
                </div>
                {answers[q.id] != null && (
                  <span className="px-3 py-1 bg-green-100 text-green-700 rounded-full text-sm font-medium border border-green-300">
                    ✓ Answered
                  </span>
                )}
              </div>

              <QuestionRenderer
                question={q}
                value={answers[q.id]}
                onChange={(val) => handleAnswerChange(q.id, val)}
              />
            </div>
          ))}
        </div>

        {/* Footer with Submit Button */}
        <div className="fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-sm border-t shadow-2xl z-40 p-4 sm:p-6">
          <div className="max-w-5xl mx-auto flex flex-col sm:flex-row justify-between items-center gap-4">
            <div className="text-sm text-gray-600 flex items-center gap-3 flex-wrap">
              <span>
                Answered: <strong>{Object.keys(answers).filter((k) => answers[k] != null).length}</strong> / {questions.length}
              </span>
              {cameraEnabled && cameraInitialized && (
                <span className="text-xs text-green-600 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>
                  Proctoring Active
                </span>
              )}
            </div>

            <div className="flex gap-4">
              <button
                onClick={() => handleSubmit(false)}
                disabled={isSubmitting || violationCount >= PROCTORING_CONFIG.MAX_VIOLATIONS}
                className={`px-8 py-3 rounded-xl font-medium transition-all ${
                  isSubmitting || violationCount >= PROCTORING_CONFIG.MAX_VIOLATIONS
                    ? 'bg-gray-400 text-gray-700 cursor-not-allowed'
                    : 'bg-gradient-to-r from-green-600 to-green-700 text-white hover:from-green-700 hover:to-green-800 shadow-lg hover:shadow-xl'
                }`}
              >
                {violationCount >= PROCTORING_CONFIG.MAX_VIOLATIONS 
                  ? '🚫 Exam Terminated' 
                  : isSubmitting 
                  ? 'Submitting...' 
                  : '📝 Submit Exam'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </SecureExamEnvironment>
  );
}
