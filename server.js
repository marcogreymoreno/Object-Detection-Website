const express = require("express");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/ort", express.static(path.join(__dirname, "node_modules/onnxruntime-web/dist")));

app.get("/api/health", (req, res) => {
    res.json({ status: "success", message: "Object Detection Website server is running." });
});

// Public Supabase values only (URL + anon key). Never expose the service-role key here.
app.get("/api/config", (req, res) => {
    res.json({
        url: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "",
        anonKey: process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ""
    });
});

module.exports = app;

if (require.main === module) {
    app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
}
