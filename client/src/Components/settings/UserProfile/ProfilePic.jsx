import React, { useRef } from 'react'
import { useSelector } from 'react-redux'

// The saved photo, in the same zone as the empty state: round, brand-red ring, "Change photo".
const ProfilePic = ({ handleFile }) => {
  const profilepic = useSelector(state => state.profileImage?.imageLink)
  const newImageRef = useRef(null)
  const handleUpdateImage = (e) => {
    handleFile(e.target.files[0])
  }

  const openFiles = (e) => {
    e.preventDefault();
    newImageRef.current.click()
  }

  return (
    <div>
      <div className="upload-label">Profile photo</div>
      <div className="upload-zone">
        <img src={profilepic} referrerPolicy="no-referrer" alt="Profile" className="upload-avatar-img" />
        <input type="file" accept="image/*" className="hidden" onChange={handleUpdateImage} ref={newImageRef} />
        <button type="button" className="upload-choose-btn" onClick={openFiles}>Change photo</button>
      </div>
    </div>
  )
}

export default ProfilePic
