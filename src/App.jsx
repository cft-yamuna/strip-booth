import React, { useEffect, useRef, useState } from "react";

const STRIP_COUNT = 3;
const CAPTURE_WIDTH = 1600;
const CAPTURE_HEIGHT = 1200;
const STRIP_TEMPLATE_SRC = "/theme/strip-template.png";
const STRIP_TEMPLATE_WIDTH = 484;
const STRIP_TEMPLATE_HEIGHT = 1596;
const STRIP_SCALE = 2;
const SAVE_URL = "/api/save-output-image";

// Photo openings inside the strip template (template pixel coordinates).
const STRIP_SLOTS = [
  { x: 44, y: 214, width: 394, height: 392 },
  { x: 44, y: 623, width: 394, height: 390 },
  { x: 44, y: 1028, width: 394, height: 392 },
];

const EMPTY_DETAILS = { name: "", mobile: "", email: "" };

function wait(milliseconds) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not load image."));
    image.src = source;
  });
}

function drawCover(ctx, source, sourceWidth, sourceHeight, x, y, width, height) {
  const sourceRatio = sourceWidth / sourceHeight;
  const targetRatio = width / height;
  let cropWidth = sourceWidth;
  let cropHeight = sourceHeight;
  let cropX = 0;
  let cropY = 0;

  if (sourceRatio > targetRatio) {
    cropWidth = sourceHeight * targetRatio;
    cropX = (sourceWidth - cropWidth) / 2;
  } else {
    cropHeight = sourceWidth / targetRatio;
    cropY = (sourceHeight - cropHeight) / 2;
  }

  ctx.drawImage(source, cropX, cropY, cropWidth, cropHeight, x, y, width, height);
}

function captureVideoFrame(video) {
  if (!video?.videoWidth || !video?.videoHeight) return null;

  const canvas = document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;

  const ctx = canvas.getContext("2d");
  drawCover(
    ctx,
    video,
    video.videoWidth,
    video.videoHeight,
    0,
    0,
    CAPTURE_WIDTH,
    CAPTURE_HEIGHT
  );

  return canvas.toDataURL("image/jpeg", 0.94);
}

async function composeStrip(captures) {
  const template = await loadImage(STRIP_TEMPLATE_SRC);
  const photos = await Promise.all(captures.map(loadImage));

  const canvas = document.createElement("canvas");
  canvas.width = STRIP_TEMPLATE_WIDTH * STRIP_SCALE;
  canvas.height = STRIP_TEMPLATE_HEIGHT * STRIP_SCALE;

  const ctx = canvas.getContext("2d");
  ctx.drawImage(template, 0, 0, canvas.width, canvas.height);

  photos.forEach((photo, index) => {
    const slot = STRIP_SLOTS[index];
    if (!slot) return;

    drawCover(
      ctx,
      photo,
      photo.naturalWidth,
      photo.naturalHeight,
      slot.x * STRIP_SCALE,
      slot.y * STRIP_SCALE,
      slot.width * STRIP_SCALE,
      slot.height * STRIP_SCALE
    );
  });

  return canvas.toDataURL("image/png");
}

function BrandHeader({ align = "center" }) {
  return (
    <div className={`brand-layer brand-${align}`} aria-hidden="true">
      <img className="brand-bcg" src="/theme/bcg-logo.png" alt="" draggable="false" />
      <img
        className="brand-garden"
        src="/theme/garden-logo.png"
        alt="Garden After Dark"
        draggable="false"
      />
    </div>
  );
}

function CameraIcon() {
  return (
    <svg className="camera-icon" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <path
        d="M10 20.5h9l4-6h18l4 6h9a4 4 0 0 1 4 4v23a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4v-23a4 4 0 0 1 4-4Z"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="35" r="10.5" stroke="currentColor" strokeWidth="3.2" />
    </svg>
  );
}

export default function App() {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const startingRef = useRef(false);
  const sequenceRef = useRef(false);
  const stripTemplateRef = useRef(null);

  const [step, setStep] = useState("start");
  const [details, setDetails] = useState(EMPTY_DETAILS);
  const [errors, setErrors] = useState({});
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [captures, setCaptures] = useState([]);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [stripUrl, setStripUrl] = useState("");
  const [progress, setProgress] = useState(0);
  const [countdown, setCountdown] = useState(null);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [saveNotice, setSaveNotice] = useState("");

  useEffect(() => {
    stripTemplateRef.current = new Image();
    stripTemplateRef.current.src = STRIP_TEMPLATE_SRC;

    return () => {
      stopStream();
    };
  }, []);

  useEffect(() => {
    if (step === "capture" || step === "processing") {
      startCamera();
    } else {
      stopStream();
    }
  }, [step]);

  function stopStream() {
    if (!streamRef.current) return;
    streamRef.current.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }

  async function startCamera() {
    if (streamRef.current || startingRef.current) return;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera access is not supported in this browser.");
      return;
    }

    startingRef.current = true;
    setCameraError("");
    setCameraReady(false);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      streamRef.current = stream;

      const video = videoRef.current;
      if (!video) {
        stopStream();
        return;
      }

      video.srcObject = stream;
      await video.play().catch(() => {});

      if (!video.videoWidth) {
        await new Promise((resolve) => {
          const done = () => {
            video.removeEventListener("loadedmetadata", done);
            resolve();
          };
          video.addEventListener("loadedmetadata", done);
          window.setTimeout(done, 3000);
        });
      }

      setCameraReady(true);
    } catch (error) {
      console.warn("Could not start camera.", error);
      setCameraError(
        error?.name === "NotAllowedError"
          ? "Camera permission was denied. Allow camera access and retry."
          : error?.message || "Could not start the camera."
      );
      setCameraReady(false);
    } finally {
      startingRef.current = false;
    }
  }

  function updateDetail(field, value) {
    setDetails((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: "" }));
  }

  function handleContinue(event) {
    event.preventDefault();

    const nextErrors = {};
    const mobileDigits = details.mobile.replace(/\D/g, "");

    if (!details.name.trim()) {
      nextErrors.name = "Please enter your name.";
    }
    if (mobileDigits.length < 7 || mobileDigits.length > 15) {
      nextErrors.mobile = "Please enter a valid mobile number.";
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email.trim())) {
      nextErrors.email = "Please enter a valid email address.";
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setStep("capture");
  }

  async function beginCaptureSequence() {
    if (!cameraReady || sequenceRef.current) return;

    sequenceRef.current = true;
    setProgress(0);
    setPhotoIndex(0);
    setCountdown(3);
    setCameraError("");
    setStep("processing");

    try {
      await wait(400);
      const frames = [];

      for (let index = 0; index < STRIP_COUNT; index += 1) {
        setPhotoIndex(index);

        for (let value = 3; value >= 1; value -= 1) {
          setCountdown(value);
          await wait(720);
        }

        setCountdown(null);
        const frame = captureVideoFrame(videoRef.current);
        if (!frame) {
          throw new Error("The camera frame was not ready.");
        }

        frames.push(frame);
        setProgress(Math.round(((index + 1) / STRIP_COUNT) * 100));
        await wait(430);
      }

      const strip = await composeStrip(frames);
      setCaptures(frames);
      setPreviewIndex(0);
      setStripUrl(strip);
      setStep("preview");
    } catch (error) {
      console.error("Photo capture failed.", error);
      setCameraError(error?.message || "Could not capture your photos.");
      setCaptures([]);
      setStripUrl("");
      setProgress(0);
      setStep("capture");
    } finally {
      setCountdown(null);
      sequenceRef.current = false;
    }
  }

  function handleRetake() {
    setCaptures([]);
    setStripUrl("");
    setPreviewIndex(0);
    setProgress(0);
    setSaveNotice("");
    setStep("capture");
  }

  async function handleSubmit() {
    if (!stripUrl || submitting) return;

    setSubmitting(true);
    setSaveNotice("");

    try {
      const response = await fetch(SAVE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageData: stripUrl, details }),
      });

      if (!response.ok) {
        throw new Error(await response.text());
      }
    } catch (error) {
      console.warn("Could not save the photo strip.", error);
      setSaveNotice("Your strip is ready, but it could not be stored on the booth.");
    } finally {
      setSubmitting(false);
      setStep("result");
    }
  }

  function goHome() {
    setStep("start");
    setDetails(EMPTY_DETAILS);
    setErrors({});
    setCaptures([]);
    setPreviewIndex(0);
    setStripUrl("");
    setProgress(0);
    setSaveNotice("");
    setCameraError("");
  }

  const showCaptureScreen = step === "capture" || step === "processing";
  const previewSource = captures[previewIndex] || captures[0];

  return (
    <div className={`app app-${step}`}>
      <div className="garden-bg" aria-hidden="true">
        <img className="bg-canopy" src="/theme/garden-canopy.png" alt="" draggable="false" />
        <img className="bg-lady" src="/theme/garden-lady.png" alt="" draggable="false" />
        <img className="bg-bottom" src="/theme/garden-bottom.png" alt="" draggable="false" />
        <div className="bg-vignette" />
      </div>

      {step === "start" && (
        <main className="screen start-screen">
          <BrandHeader align="start" />
          <section className="start-copy">
            <h1>
              Strip
              <br />
              Photobooth
            </h1>
            <p className="start-tagline">Capture &bull; Create &bull; Get</p>
            <button className="btn btn-gold start-button" type="button" onClick={() => setStep("details")}>
              Start
            </button>
          </section>
        </main>
      )}

      {step === "details" && (
        <main className="screen details-screen">
          <BrandHeader />
          <section className="details-content">
            <h1>Let&rsquo;s Get Started</h1>
            <p className="details-subtitle">Enter your details to begin.</p>

            <form className="details-form" onSubmit={handleContinue} noValidate>
              <label className="field">
                <span>Your name</span>
                <input
                  type="text"
                  value={details.name}
                  onChange={(event) => updateDetail("name", event.target.value)}
                  autoComplete="name"
                  autoCapitalize="words"
                  aria-invalid={Boolean(errors.name)}
                />
                {errors.name && <small className="field-error">{errors.name}</small>}
              </label>

              <label className="field">
                <span>Mobile number</span>
                <input
                  type="tel"
                  inputMode="tel"
                  value={details.mobile}
                  onChange={(event) => updateDetail("mobile", event.target.value)}
                  autoComplete="tel"
                  aria-invalid={Boolean(errors.mobile)}
                />
                {errors.mobile && <small className="field-error">{errors.mobile}</small>}
              </label>

              <label className="field">
                <span>Email address</span>
                <input
                  type="email"
                  value={details.email}
                  onChange={(event) => updateDetail("email", event.target.value)}
                  autoComplete="email"
                  aria-invalid={Boolean(errors.email)}
                />
                {errors.email && <small className="field-error">{errors.email}</small>}
              </label>

              <button className="btn btn-gold continue-button" type="submit">
                Continue
              </button>
            </form>
          </section>
        </main>
      )}

      {showCaptureScreen && (
        <main
          className={`screen capture-screen ${step === "processing" ? "screen-hidden" : ""}`.trim()}
          aria-hidden={step === "processing"}
        >
          <BrandHeader />
          <section className="capture-content">
            <h1>Take Your Photo</h1>

            <div className="camera-frame">
              <span className="frame-corner corner-tl" />
              <span className="frame-corner corner-tr" />
              <span className="frame-corner corner-bl" />
              <span className="frame-corner corner-br" />

              <div className="camera-window">
                <video ref={videoRef} autoPlay playsInline muted />
                {!cameraReady && (
                  <div className="camera-placeholder">
                    {cameraError ? (
                      <>
                        <p>{cameraError}</p>
                        <button className="btn btn-outline small" type="button" onClick={startCamera}>
                          Retry camera
                        </button>
                      </>
                    ) : (
                      <p>Starting camera&hellip;</p>
                    )}
                  </div>
                )}
              </div>
            </div>

            <button
              className="btn btn-gold capture-button"
              type="button"
              disabled={!cameraReady}
              onClick={beginCaptureSequence}
            >
              Capture
            </button>
          </section>
        </main>
      )}

      {step === "processing" && (
        <main className="screen processing-screen">
          <BrandHeader />
          <section className="processing-content">
            <h1>Making Memories</h1>

            <div className="progress-ring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
              <svg viewBox="0 0 240 240" aria-hidden="true">
                <defs>
                  <linearGradient id="ring-gradient" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#fff3bf" />
                    <stop offset="45%" stopColor="#f7cc70" />
                    <stop offset="100%" stopColor="#e29a2b" />
                  </linearGradient>
                </defs>
                <circle className="ring-track" cx="120" cy="120" r="101" />
                <circle
                  className="ring-progress"
                  cx="120"
                  cy="120"
                  r="101"
                  style={{ strokeDashoffset: 634.6 - (634.6 * progress) / 100 }}
                />
              </svg>

              <div className="progress-center" aria-live="polite">
                {countdown ? <span className="countdown-value">{countdown}</span> : <CameraIcon />}
              </div>
            </div>

            <p className="processing-caption">Photo {Math.min(photoIndex + 1, STRIP_COUNT)} of {STRIP_COUNT}</p>
          </section>
        </main>
      )}

      {step === "preview" && previewSource && (
        <main className="screen preview-screen">
          <BrandHeader />
          <section className="preview-content">
            <h1>Preview Your Photo</h1>

            <div className="preview-photo">
              <img src={previewSource} alt={`Captured photo ${previewIndex + 1}`} />
            </div>

            <div className="preview-thumbs" aria-label="Captured photos">
              {captures.map((capture, index) => (
                <button
                  className={`preview-thumb ${index === previewIndex ? "is-active" : ""}`.trim()}
                  type="button"
                  key={index}
                  onClick={() => setPreviewIndex(index)}
                  aria-label={`Show photo ${index + 1}`}
                  aria-pressed={index === previewIndex}
                >
                  <img src={capture} alt="" />
                </button>
              ))}
            </div>

            <div className="preview-actions">
              <button className="btn btn-outline" type="button" onClick={handleRetake}>
                Retake
              </button>
              <button className="btn btn-gold" type="button" onClick={handleSubmit} disabled={submitting}>
                {submitting ? "Submitting\u2026" : "Submit"}
              </button>
            </div>
          </section>
        </main>
      )}

      {step === "result" && stripUrl && (
        <main className="screen result-screen">
          <BrandHeader />
          <section className="result-content">
            <div className="result-strip">
              <img src={stripUrl} alt="Your finished photo strip" />
            </div>

            <div className="result-copy">
              <h1>
                Your Photo
                <br />
                Strip is Ready!
              </h1>

              <div className="result-actions">
                <button className="btn btn-outline" type="button" onClick={() => window.print()}>
                  Print
                </button>
                <button className="btn btn-gold" type="button" onClick={goHome}>
                  Home
                </button>
              </div>

              {saveNotice && <p className="save-notice">{saveNotice}</p>}
            </div>
          </section>
        </main>
      )}

      {stripUrl && (
        <div className="print-output" aria-hidden="true">
          <img src={stripUrl} alt="" />
          <img src={stripUrl} alt="" />
        </div>
      )}
    </div>
  );
}
