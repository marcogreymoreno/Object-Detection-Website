
const imageInput = document.getElementById("imageInput");
const imagePreview = document.getElementById("imagePreview");
const cameraPreview = document.getElementById("cameraPreview");

const detectButton = document.getElementById("detectButton");
const startCameraButton = document.getElementById("startCameraButton");
const stopCameraButton = document.getElementById("stopCameraButton");

const statusMessage = document.getElementById("statusMessage");
const modelSelect = document.getElementById("modelSelect");

const canvas = document.getElementById("detectionCanvas");
const ctx = canvas.getContext("2d");
const results = document.getElementById("results");

const IMAGE_SIZE = 640;
let CONFIDENCE_THRESHOLD = 0.25;

const confidenceSlider = document.getElementById("confidenceSlider");
const confidenceValue = document.getElementById("confidenceValue");
const IOU_THRESHOLD = 0.45;

const modelFiles = {
    electricfan: "/models/electricfan.onnx",
    wristwatch: "/models/wristwatch.onnx",
    lightswitch: "/models/lightswitch.onnx"
};

const classNames = {
    electricfan: "Electric Fan",
    wristwatch: "Wristwatch",
    lightswitch: "Light Switch"
};

const modelCache = new Map();

let currentImageURL = null;
let cameraStream = null;
let cameraActive = false;

ort.env.wasm.wasmPaths = "/ort/";
ort.env.wasm.numThreads = 1;

async function loadModel(modelName) {
    if (modelCache.has(modelName)) {
        return modelCache.get(modelName);
    }

    statusMessage.textContent = "Loading " + classNames[modelName] + " model...";

    const session = await ort.InferenceSession.create(
        modelFiles[modelName],
        {
            executionProviders: ["wasm"],
            graphOptimizationLevel: "all"
        }
    );

    modelCache.set(modelName, session);

    return session;
}

function getSourceDimensions(source) {
    return {
        width: source.videoWidth || source.naturalWidth,
        height: source.videoHeight || source.naturalHeight
    };
}

function preprocessImage(source) {
    const dimensions = getSourceDimensions(source);
    const sourceWidth = dimensions.width;
    const sourceHeight = dimensions.height;

    const scale = Math.min(
        IMAGE_SIZE / sourceWidth,
        IMAGE_SIZE / sourceHeight
    );

    const resizedWidth = Math.round(sourceWidth * scale);
    const resizedHeight = Math.round(sourceHeight * scale);

    const padX = (IMAGE_SIZE - resizedWidth) / 2;
    const padY = (IMAGE_SIZE - resizedHeight) / 2;

    const offscreenCanvas = document.createElement("canvas");
    offscreenCanvas.width = IMAGE_SIZE;
    offscreenCanvas.height = IMAGE_SIZE;

    const offscreenContext = offscreenCanvas.getContext("2d");

    offscreenContext.fillStyle = "rgb(114, 114, 114)";
    offscreenContext.fillRect(0, 0, IMAGE_SIZE, IMAGE_SIZE);

    offscreenContext.drawImage(
        source,
        0,
        0,
        sourceWidth,
        sourceHeight,
        padX,
        padY,
        resizedWidth,
        resizedHeight
    );

    const imageData = offscreenContext.getImageData(
        0,
        0,
        IMAGE_SIZE,
        IMAGE_SIZE
    );

    const input = new Float32Array(1 * 3 * IMAGE_SIZE * IMAGE_SIZE);

    for (let i = 0; i < IMAGE_SIZE * IMAGE_SIZE; i++) {
        input[i] = imageData.data[i * 4] / 255;
        input[i + IMAGE_SIZE * IMAGE_SIZE] =
            imageData.data[i * 4 + 1] / 255;
        input[i + 2 * IMAGE_SIZE * IMAGE_SIZE] =
            imageData.data[i * 4 + 2] / 255;
    }

    const tensor = new ort.Tensor(
        "float32",
        input,
        [1, 3, IMAGE_SIZE, IMAGE_SIZE]
    );

    return {
        tensor,
        scale,
        padX,
        padY,
        sourceWidth,
        sourceHeight
    };
}

function calculateIoU(boxA, boxB) {
    const x1 = Math.max(boxA.x1, boxB.x1);
    const y1 = Math.max(boxA.y1, boxB.y1);
    const x2 = Math.min(boxA.x2, boxB.x2);
    const y2 = Math.min(boxA.y2, boxB.y2);

    const intersectionWidth = Math.max(0, x2 - x1);
    const intersectionHeight = Math.max(0, y2 - y1);

    const intersectionArea = intersectionWidth * intersectionHeight;

    const areaA =
        (boxA.x2 - boxA.x1) * (boxA.y2 - boxA.y1);

    const areaB =
        (boxB.x2 - boxB.x1) * (boxB.y2 - boxB.y1);

    return intersectionArea / (areaA + areaB - intersectionArea + 1e-6);
}

function nonMaximumSuppression(detections) {
    detections.sort((a, b) => b.confidence - a.confidence);

    const selected = [];

    while (detections.length > 0) {
        const best = detections.shift();
        selected.push(best);

        detections = detections.filter(detection => {
            return calculateIoU(best, detection) < IOU_THRESHOLD;
        });
    }

    return selected;
}

function processOutput(output, shape, preprocessing) {
    const detections = [];

    const data = output;
    const transposed = shape[1] === 5;

    const numDetections = transposed ? shape[2] : shape[1];

    for (let i = 0; i < numDetections; i++) {
        let centerX;
        let centerY;
        let width;
        let height;
        let confidence;

        if (transposed) {
            centerX = data[i];
            centerY = data[numDetections + i];
            width = data[2 * numDetections + i];
            height = data[3 * numDetections + i];
            confidence = data[4 * numDetections + i];
        } else {
            const offset = i * 5;

            centerX = data[offset];
            centerY = data[offset + 1];
            width = data[offset + 2];
            height = data[offset + 3];
            confidence = data[offset + 4];
        }

        if (confidence < CONFIDENCE_THRESHOLD) {
            continue;
        }

        let x1 = (centerX - width / 2 - preprocessing.padX) /
            preprocessing.scale;

        let y1 = (centerY - height / 2 - preprocessing.padY) /
            preprocessing.scale;

        let x2 = (centerX + width / 2 - preprocessing.padX) /
            preprocessing.scale;

        let y2 = (centerY + height / 2 - preprocessing.padY) /
            preprocessing.scale;

        x1 = Math.max(0, Math.min(x1, preprocessing.sourceWidth));
        y1 = Math.max(0, Math.min(y1, preprocessing.sourceHeight));
        x2 = Math.max(0, Math.min(x2, preprocessing.sourceWidth));
        y2 = Math.max(0, Math.min(y2, preprocessing.sourceHeight));

        if (x2 <= x1 || y2 <= y1) {
            continue;
        }

        detections.push({
            x1,
            y1,
            x2,
            y2,
            confidence
        });
    }

    return nonMaximumSuppression(detections);
}

function drawDetections(detections, label, sourceWidth, sourceHeight) {
    canvas.width = sourceWidth;
    canvas.height = sourceHeight;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    detections.forEach(detection => {
        const width = detection.x2 - detection.x1;
        const height = detection.y2 - detection.y1;

        ctx.strokeStyle = "#00ff00";
        ctx.lineWidth = Math.max(2, sourceWidth / 300);

        ctx.strokeRect(
            detection.x1,
            detection.y1,
            width,
            height
        );

        const confidence = (detection.confidence * 100).toFixed(1);
        const text = `${label} ${confidence}%`;

        const fontSize = Math.max(14, sourceWidth / 45);

        ctx.font = `bold ${fontSize}px Arial`;

        const textWidth = ctx.measureText(text).width;
        const textHeight = fontSize + 8;

        const textY = Math.max(0, detection.y1 - textHeight);

        ctx.fillStyle = "#00ff00";
        ctx.fillRect(
            detection.x1,
            textY,
            textWidth + 10,
            textHeight
        );

        ctx.fillStyle = "#000000";
        ctx.fillText(
            text,
            detection.x1 + 5,
            textY + fontSize
        );
    });
}

function displayResults(detections, label) {
    if (detections.length === 0) {
        results.textContent = "No object detected at " + Math.round(CONFIDENCE_THRESHOLD * 100) + "% threshold. Objects counted: 0";
        return;
    }

    results.innerHTML = "";

    const total = document.createElement("p");
    total.innerHTML = "<strong>Objects counted: " + detections.length + "</strong>";
    results.appendChild(total);

    detections.forEach((detection, index) => {
        const item = document.createElement("p");

        item.textContent =
            `${index + 1}. ${label} - ${(detection.confidence * 100).toFixed(1)}% confidence`;

        results.appendChild(item);
    });
}

async function runDetection(source, isCamera = false) {
    const modelName = modelSelect.value;
    const label = classNames[modelName];

    const dimensions = getSourceDimensions(source);

    if (!dimensions.width || !dimensions.height) {
        return;
    }

    try {
        const session = await loadModel(modelName);

        const preprocessing = preprocessImage(source);

        const inputName = session.inputNames[0];

        const feeds = {
            [inputName]: preprocessing.tensor
        };

        const startTime = performance.now();

        const output = await session.run(feeds);

        const inferenceTime = performance.now() - startTime;

        const outputName = session.outputNames[0];
        const outputTensor = output[outputName];

        const detections = processOutput(
            outputTensor.data,
            outputTensor.dims,
            preprocessing
        );

        drawDetections(
            detections,
            label,
            preprocessing.sourceWidth,
            preprocessing.sourceHeight
        );

        displayResults(detections, label);

        window.dispatchEvent(new CustomEvent("detection-done", { detail: {
        modelName, label, detections, inferenceTime, isCamera, source,
        threshold: CONFIDENCE_THRESHOLD } }));

        if (isCamera) {
            statusMessage.textContent =
                `Camera running | ${detections.length} object(s) detected | ${inferenceTime.toFixed(1)} ms`;
        } else {
            statusMessage.textContent =
                `Detection completed in ${inferenceTime.toFixed(1)} ms.`;
        }

    } catch (error) {
        console.error("Detection error:", error);

        statusMessage.textContent =
            "Detection failed. Please check the selected model.";

        if (isCamera) {
            stopCamera();
        }
    }
}

imageInput.addEventListener("change", () => {
    stopCamera();

    const file = imageInput.files[0];

    if (!file) {
        return;
    }

    if (!file.type.startsWith("image/")) {
        statusMessage.textContent = "Please select a valid image file.";
        return;
    }

    if (currentImageURL) {
        URL.revokeObjectURL(currentImageURL);
    }

    currentImageURL = URL.createObjectURL(file);

    imagePreview.src = currentImageURL;
    imagePreview.style.display = "block";
    cameraPreview.style.display = "none";

    detectButton.disabled = true;

    imagePreview.onload = () => {
        canvas.width = imagePreview.naturalWidth;
        canvas.height = imagePreview.naturalHeight;

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        detectButton.disabled = false;

        statusMessage.textContent =
            "Image ready. Click Detect Objects in Image.";

        results.textContent = "No detections yet.";
    };
});

detectButton.addEventListener("click", async () => {
    if (!imagePreview.src) {
        return;
    }

    detectButton.disabled = true;
    statusMessage.textContent = "Detecting objects...";

    await runDetection(imagePreview, false);

    detectButton.disabled = false;
});

startCameraButton.addEventListener("click", async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        statusMessage.textContent =
            "Camera access is unavailable in this browser or connection.";
        return;
    }

    try {
        statusMessage.textContent = "Starting camera...";

        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: { ideal: "environment" }
            },
            audio: false
        });

        cameraPreview.srcObject = cameraStream;

        await cameraPreview.play();

        cameraPreview.style.display = "block";
        imagePreview.style.display = "none";

        detectButton.disabled = true;
        startCameraButton.disabled = true;
        stopCameraButton.disabled = false;

        cameraActive = true;

        results.textContent = "Waiting for detections...";

        cameraDetectionLoop();

    } catch (error) {
        console.error("Camera error:", error);

        statusMessage.textContent =
            "Unable to access camera. Please allow camera permission and try again.";

        stopCamera();
    }
});

async function cameraDetectionLoop() {
    while (cameraActive) {
        const frameStart = performance.now();

        if (cameraPreview.readyState >= 2) {
            await runDetection(cameraPreview, true);
        }

        const elapsed = performance.now() - frameStart;
        const delay = Math.max(0, 200 - elapsed);

        if (cameraActive) {
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}

function stopCamera() {
    cameraActive = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    cameraPreview.srcObject = null;
    cameraPreview.style.display = "none";

    startCameraButton.disabled = false;
    stopCameraButton.disabled = true;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (imagePreview.src && imagePreview.complete) {
        imagePreview.style.display = "block";
        detectButton.disabled = false;
    } else {
        imagePreview.style.display = "none";
        detectButton.disabled = true;
    }

    statusMessage.textContent = "Camera stopped.";
}

stopCameraButton.addEventListener("click", stopCamera);

modelSelect.addEventListener("change", () => {
    results.textContent = "Model changed. Ready for detection.";

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (cameraActive) {
        statusMessage.textContent =
            "Model changed. Camera detection will use the new model.";
    } else {
        statusMessage.textContent =
            "Model selected. Upload an image or start your camera.";
    }

});

confidenceSlider.addEventListener("input", () => {
    CONFIDENCE_THRESHOLD = Number(confidenceSlider.value) / 100;

    confidenceValue.textContent = confidenceSlider.value + "%";
});

window.runDetection = runDetection;