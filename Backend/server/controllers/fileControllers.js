import aiService from "../services/aiService.js";

// GET
export async function getFiles(req,res){
    try{
        const response = await aiService.get('/files');
        return res.status(200).json(response.data)
    }catch (err) {
        console.error("Get Files Error:", err.message);

        return res.status(err.response?.status || 503).json({
            success: false,
            message: "Unable to fetch files",
            error: err.response?.data || err.message
        });
    }
};

// GET /api/files/:id/preview
export const previewFile = async (req, res) => {
    try {
        const response = await aiService.get(`/files/${encodeURIComponent(req.params.id)}/preview`, { responseType:"stream"});
        res.setHeader(
            "Content-Type",
            response.headers["content-type"] || "application/octet-stream"
        );
        res.setHeader(
            "Content-Disposition",
            response.headers["content-disposition"] || "inline"
        );
        response.data.pipe(res);
    } catch (err) {
        console.error("Preview File Error:", err.message);
        return res.status(err.response?.status || 503).json({
            success: false,
            message: "Unable to preview file",
            error: err.response?.data || err.message
        });
    }
};


// GET /api/files/:id/download
export const downloadFile = async (req, res) => {
    try {
        // Fetch metadata to obtain the actual filename.
        const metadataResponse = await aiService.get("/files");
        const files = metadataResponse.data.files || [];
        const file = files.find(
            item => item.file_id === req.params.id
        );

        if (!file) {
            return res.status(404).json({
                success: false,
                message: "File not found"
            });
        }

        const response = await aiService.get(`/files/${encodeURIComponent(file.filename)}`,{ responseType: "stream" });

        res.setHeader(
            "Content-Type",
            response.headers["content-type"] || "application/octet-stream"
        );

        res.setHeader(
            "Content-Disposition",
            `attachment; filename="${encodeURIComponent(file.filename)}"`
        );

        response.data.pipe(res);
    } catch (err) {
        console.error("Download File Error:", err.message);
        return res.status(err.response?.status || 503).json({
            success: false,
            message: "Unable to download file",
            error: err.response?.data || err.message
        });
    }
};


// DELETE /api/files/:id
export const deleteFile = async (req, res) => {
    try {
        const response = await aiService.delete( `/files/${encodeURIComponent(req.params.id)}`);
        return res.status(200).json(response.data);
    } catch (err) {
        console.error("Delete File Error:", err.message);
        return res.status(err.response?.status || 503).json({
            success: false,
            message: "Unable to delete file",
            error: err.response?.data || err.message
        });
    }
};