import React from 'react'
import { UploadCloud } from 'lucide-react'

// The empty photo box (Bid Bison's "upload zone": dashed, turns red on hover).
const Upload = ({ handleFile }) => {
  const handleFileChange = (e) => {
    handleFile(e.target.files[0]);
  };

  return (
    <div>
      <div className="upload-label">Profile photo</div>
      <div className="upload-zone">
        <UploadCloud className="w-6 h-6 mx-auto mb-2" style={{ color: 'var(--color-text-muted)' }} />
        <p className="upload-hint">Upload a photo for your account</p>
        <label>
          <input type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
          <span className="upload-choose-btn">Choose File</span>
        </label>
      </div>
    </div>
  )
}

export default Upload
