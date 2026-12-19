
const express = require("express");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, "public")));

app.use(
    "/ort",
    express.static(path.join(__dirname, "node_modules/onnxruntime-web/dist"))
);

app.get("/api/health", (req, res) => {
    res.json({
        status: "success",
        message: "Object Detection Website server is running."
    });
});

module.exports = app;