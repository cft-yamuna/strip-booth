import React, { useEffect, useRef, useState } from "react";

const STRIP_COUNT = 3;
const CAPTURE_WIDTH = 1600;
const CAPTURE_HEIGHT = 1200;
const STRIP_TEMPLATE_SRC = "/theme/strip-template.png";
const STRIP_TEMPLATE_WIDTH = 484;
const STRIP_TEMPLATE_HEIGHT = 1596;
const STRIP_SCALE = 2;
const PRINT_SHEET_WIDTH = 1200;
const PRINT_SHEET_HEIGHT = 1800;
// The strip (484:1596) is slightly narrower than half a 4:6 sheet (600:1800),
// so the page can only be filled edge to edge by trimming a little of the
// strip's height. The bias keeps the top logo and the bottom label evenly cropped.
const PRINT_SHEET_CROP_BIAS = 0.53;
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

function hasDamagedCameraFrame(pixels, width, height) {
  // The WB7022 can fill the lower part of a frame with one color.
  const bottom = (height - 2) * width * 4;
  const center = bottom + Math.floor(width / 2) * 4;
  let flatRows = 0;

  for (let y = height - 2; y >= 2; y -= 1) {
    let flat = true;
    for (let x = 4; x < width - 4; x += 1) {
      const pixel = (y * width + x) * 4;
      if (
        Math.abs(pixels[pixel] - pixels[center]) > 8 ||
        Math.abs(pixels[pixel + 1] - pixels[center + 1]) > 8 ||
        Math.abs(pixels[pixel + 2] - pixels[center + 2]) > 8
      ) {
        flat = false;
        break;
      }
    }
    if (!flat) break;
    flatRows += 1;
  }

  return flatRows >= height / 4 && flatRows <= height - 6;
}

function startCheckedPreview(video, output, onReady) {
  const sample = document.createElement("canvas");
  sample.width = 48;
  sample.height = 36;
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  const outputContext = output.getContext("2d", { alpha: false });
  let callbackId = video.requestVideoFrameCallback(update);

  function update(_now, metadata) {
    callbackId = video.requestVideoFrameCallback(update);
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const frame = new VideoFrame(video, { timestamp: Math.round(metadata.mediaTime * 1e6) });
    try {
      drawCover(sampleContext, frame, frame.displayWidth, frame.displayHeight, 0, 0, sample.width, sample.height);
      const { data } = sampleContext.getImageData(0, 0, sample.width, sample.height);
      if (hasDamagedCameraFrame(data, sample.width, sample.height)) return;

      drawCover(outputContext, frame, frame.displayWidth, frame.displayHeight, 0, 0, output.width, output.height);
      if (output.hidden) {
        output.hidden = false;
        onReady();
      }
    } finally {
      frame.close();
    }
  }

  return () => {
    video.cancelVideoFrameCallback(callbackId);
    output.hidden = true;
  };
}

function captureVideoFrame(video, checkedPreview) {
  if (checkedPreview && !checkedPreview.hidden) return checkedPreview.toDataURL("image/jpeg", 0.94);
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

// A 4 x 6 print sheet with the strip duplicated side by side and scaled to
// cover the page, ready to save and to cut into two copies.
async function composePrintSheet(stripSource) {
  const strip = await loadImage(stripSource);

  const canvas = document.createElement("canvas");
  canvas.width = PRINT_SHEET_WIDTH;
  canvas.height = PRINT_SHEET_HEIGHT;

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const width = PRINT_SHEET_WIDTH / 2;
  const scale = width / strip.naturalWidth;
  const sourceHeight = PRINT_SHEET_HEIGHT / scale;
  const sourceY = Math.max(0, (strip.naturalHeight - sourceHeight) * PRINT_SHEET_CROP_BIAS);

  for (let copy = 0; copy < 2; copy += 1) {
    ctx.drawImage(
      strip,
      0,
      sourceY,
      strip.naturalWidth,
      sourceHeight,
      copy * width,
      0,
      width,
      PRINT_SHEET_HEIGHT
    );
  }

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

export default function App() {
  const videoRef = useRef(null);
  const checkedPreviewRef = useRef(null);
  const stopCheckedPreviewRef = useRef(null);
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
  const [sheetUrl, setSheetUrl] = useState("");
  const [countdown, setCountdown] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [saveNotice, setSaveNotice] = useState("");
  const [stripDownload, setStripDownload] = useState(null);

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
    stopCheckedPreviewRef.current?.();
    stopCheckedPreviewRef.current = null;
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
          frameRate: { ideal: 60 },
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

      const checkedPreview = checkedPreviewRef.current;
      if (
        checkedPreview &&
        /\bWB7022\b/i.test(stream.getVideoTracks()[0]?.label ?? "") &&
        typeof video.requestVideoFrameCallback === "function" &&
        typeof VideoFrame === "function"
      ) {
        stopCheckedPreviewRef.current = startCheckedPreview(video, checkedPreview, () => setCameraReady(true));
      } else {
        setCameraReady(true);
      }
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
    setCountdown(3);
    setCameraError("");
    setStep("processing");

    try {
      await wait(400);
      const frames = [];

      for (let index = 0; index < STRIP_COUNT; index += 1) {
        for (let value = 3; value >= 1; value -= 1) {
          setCountdown(value);
          await wait(720);
        }

        const frame = captureVideoFrame(videoRef.current, checkedPreviewRef.current);
        if (!frame) {
          throw new Error("The camera frame was not ready.");
        }

        frames.push(frame);
        setCountdown(null);
        await wait(430);
      }

      const strip = await composeStrip(frames);
      const sheet = await composePrintSheet(strip);
      setCaptures(frames);
      setPreviewIndex(0);
      setStripUrl(strip);
      setSheetUrl(sheet);
      setStep("preview");
    } catch (error) {
      console.error("Photo capture failed.", error);
      setCameraError(error?.message || "Could not capture your photos.");
      setCaptures([]);
      setStripUrl("");
      setSheetUrl("");
      setStep("capture");
    } finally {
      setCountdown(null);
      sequenceRef.current = false;
    }
  }

  function handleRetake() {
    setCaptures([]);
    setStripUrl("");
    setSheetUrl("");
    setPreviewIndex(0);
    setSaveNotice("");
    setStep("capture");
  }

  async function handleSubmit() {
    if (!sheetUrl || submitting) return;

    setSubmitting(true);
    setSaveNotice("");

    try {
      const response = await fetch(SAVE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageData: sheetUrl, details }),
      });

      if (!response.ok) {
        throw new Error(await response.text());
      }

      const { download, storageError, tableError } = await response.json();
      if (storageError) console.warn("Supabase upload failed.", storageError);
      if (tableError) console.warn("Guest details could not be stored.", tableError);
      setStripDownload(download ?? null);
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
    setSheetUrl("");
    setSaveNotice("");
    setStripDownload(null);
    setCameraError("");
  }

  const isCapturing = step === "processing";
  const showCaptureScreen = step === "capture" || isCapturing;
  const previewSource = captures[previewIndex] || captures[0];

  return (
    <div className={`app app-${step}`}>
      <div className="garden-bg" aria-hidden="true" />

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
            <button className="btn start-button" type="button" onClick={() => setStep("details")}>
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

              <button className="btn continue-button" type="submit">
                Continue
              </button>
            </form>
          </section>
        </main>
      )}

      {showCaptureScreen && (
        <main className="screen capture-screen">
          <BrandHeader />
          <section className="capture-content">
            <div className="capture-heading">
              <h1>Take Your Photo</h1>
            </div>

            <div className="camera-frame">
              <span className="frame-corner corner-tl" />
              <span className="frame-corner corner-tr" />
              <span className="frame-corner corner-bl" />
              <span className="frame-corner corner-br" />

              <div className="camera-window">
                <video ref={videoRef} autoPlay playsInline muted />
                <canvas ref={checkedPreviewRef} width={CAPTURE_WIDTH} height={CAPTURE_HEIGHT} hidden />
                {!cameraReady && (
                  <div className="camera-placeholder">
                    {cameraError ? (
                      <>
                        <p>{cameraError}</p>
                        <button className="btn small" type="button" onClick={startCamera}>
                          Retry camera
                        </button>
                      </>
                    ) : (
                      <p>Starting camera&hellip;</p>
                    )}
                  </div>
                )}
              </div>

              {isCapturing && countdown === null && <div className="capture-flash" aria-hidden="true" />}

              <div className="camera-countdown" aria-live="polite" aria-atomic="true">
                {countdown !== null && <span className="countdown-value" key={countdown}>{countdown}</span>}
              </div>
            </div>

            <button
              className="btn capture-button"
              type="button"
              disabled={!cameraReady || isCapturing}
              onClick={beginCaptureSequence}
            >
              Capture
            </button>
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
              <button className="btn btn-secondary" type="button" onClick={handleRetake}>
                Retake
              </button>
              <button className="btn" type="button" onClick={handleSubmit} disabled={submitting}>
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

              {stripDownload ? (
                <a className="result-download" href={stripDownload.url} target="_blank" rel="noreferrer" aria-label="Download photo strip">
                  <img src={stripDownload.qrCode} alt="" />
                </a>
              ) : (
                <a className="result-download" href={sheetUrl} download="photo-strip.png">
                  Download photo strip
                </a>
              )}

              <div className="result-actions">
                <button className="btn" type="button" onClick={() => window.print()}>
                  <img src="/theme/result-print.png" alt="Print" width={287} height={91} draggable="false" />
                </button>
                <button className="btn" type="button" onClick={goHome}>
                  <img src="/theme/result-home.png" alt="Home" width={287} height={91} draggable="false" />
                </button>
              </div>

              {saveNotice && <p className="save-notice">{saveNotice}</p>}
            </div>
          </section>
        </main>
      )}

      {sheetUrl && (
        <div className="print-output" aria-hidden="true">
          <img src={sheetUrl} alt="" />
        </div>
      )}
    </div>
  );
}
