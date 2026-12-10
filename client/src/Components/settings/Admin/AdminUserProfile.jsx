import React, { useState, useRef, useEffect } from "react";
import ProfilePic from "../UserProfile/ProfilePic";
import Upload from "../UserProfile/Upload";
import Preview from "../UserProfile/Preview";
import { useSelector, useDispatch } from 'react-redux';
import { updateProfileDetails } from '../../../redux/slices/authSlice.js';
import axios from 'axios';
import BeatLoader from "react-spinners/BeatLoader";
import { User, Phone, Mail, Edit3, Crown, Shield, Building } from "lucide-react";

export default function AdminUserProfile() {
  const dispatch = useDispatch();
  const Details = useSelector((state) => state.Auth.user);
  const pic = useSelector(state => state.profileImage?.imageLink);

  const [firstname, setFirstname] = useState('');
  const [lastname, setLastname] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [email, setEmail] = useState('');

  const [loading, setLoading] = useState(false);
  const [image, setImage] = useState(null);
  const [close, setClose] = useState(true);

  const [firstNameStatus, setFirstNameStatus] = useState(true);
  const [firstNameColor, setFirstNameColor] = useState('#9AA4B2');

  const [lastNameStatus, setLastNameStatus] = useState(true);
  const [lastNameColor, setLastNameColor] = useState('#9AA4B2');

  const [phoneStatus, setPhoneStatus] = useState(true);
  const [phoneColor, setPhoneColor] = useState('#9AA4B2');

  const [whatsappStatus, setWhatsappStatus] = useState(true);
  const [whatsappColor, setWhatsappColor] = useState('#9AA4B2');

  const [emailStatus, setEmailStatus] = useState(true);
  const [emailColor, setEmailColor] = useState('#9AA4B2');

  const submitBtn = useRef(null);

  useEffect(() => {
    if (Details) {
      setFirstname(Details.firstName || '');
      setLastname(Details.lastName || '');
      setPhone(Details.phone || '');
      setWhatsapp(Details.whatsapp || '');
      setEmail(Details.email || '');
    }
  }, [Details]);

  const validateFirstName = (value) => {
    const namePattern = /^[A-Za-z\s]{2,}$/;
    if (!namePattern.test(value)) {
      setFirstNameStatus(false);
      setFirstNameColor('#E5484D');
      return false;
    } else {
      setFirstNameStatus(true);
      setFirstNameColor('#12B76A');
      return true;
    }
  };

  const validateLastName = (value) => {
    const namePattern = /^[A-Za-z\s]{2,}$/;
    if (!namePattern.test(value)) {
      setLastNameStatus(false);
      setLastNameColor('#E5484D');
      return false;
    } else {
      setLastNameStatus(true);
      setLastNameColor('#12B76A');
      return true;
    }
  };

  const validatePhone = (value) => {
    const phonePattern = /^\d{10}$/;
    if (!phonePattern.test(value)) {
      setPhoneStatus(false);
      setPhoneColor('#E5484D');
      return false;
    } else {
      setPhoneStatus(true);
      setPhoneColor('#12B76A');
      return true;
    }
  };

  const validateWhatsapp = (value) => {
    const whatsappPattern = /^\d{10}$/;
    if (!whatsappPattern.test(value)) {
      setWhatsappStatus(false);
      setWhatsappColor('#E5484D');
      return false;
    } else {
      setWhatsappStatus(true);
      setWhatsappColor('#12B76A');
      return true;
    }
  };

  const validateEmail = (value) => {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(value)) {
      setEmailStatus(false);
      setEmailColor('#E5484D');
      return false;
    } else {
      setEmailStatus(true);
      setEmailColor('#12B76A');
      return true;
    }
  };

  const validateForm = () => {
    const isFirstNameValid = validateFirstName(firstname);
    const isLastNameValid = validateLastName(lastname);
    const isPhoneValid = validatePhone(phone);
    const isWhatsappValid = validateWhatsapp(whatsapp);
    const isEmailValid = validateEmail(email);

    return isFirstNameValid && isLastNameValid && isPhoneValid && isWhatsappValid && isEmailValid;
  };

  const handleFirstNameChange = (e) => {
    setFirstname(e.target.value);
    validateFirstName(e.target.value);
  };

  const handleLastNameChange = (e) => {
    setLastname(e.target.value);
    validateLastName(e.target.value);
  };

  const handlePhoneChange = (e) => {
    setPhone(e.target.value);
    validatePhone(e.target.value);
  };

  const handleWhatsappChange = (e) => {
    setWhatsapp(e.target.value);
    validateWhatsapp(e.target.value);
  };

  const handleEmailChange = (e) => {
    setEmail(e.target.value);
    validateEmail(e.target.value);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    if (!validateForm()) {
      return;
    }

    setLoading(true);
    
    try {
      const response = await axios.put(`${import.meta.env.VITE_BASE_URI}/app/update-details`, {
        firstname,
        lastname,
        phone,
        whatsapp,
        email
      }, { withCredentials: true });

      if (response.status === 200) {
        dispatch(updateProfileDetails({
          firstName: firstname,
          lastName: lastname,
          phone: phone,
          whatsapp: whatsapp,
          email: email
        }));
      }
    } catch (error) {
      console.error("Error updating profile:", error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      {/* Admin Header */}
      <div className="bg-gradient-to-br from-[#E5484D] to-[#B92B31] rounded-[0.6906rem] p-8 text-white">
        <div className="flex items-center gap-6">
          <div className="w-20 h-20 bg-white/20 backdrop-blur-sm rounded-[0.6906rem] flex items-center justify-center">
            <Crown className="w-10 h-10 text-white" />
          </div>
          <div>
            <h1 className="text-3xl font-bold mb-2">Admin Profile Settings</h1>
            <p className="text-white/80 text-lg">
              Manage your agency owner account information
            </p>
            <div className="mt-3 flex items-center gap-4">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4" />
                <span className="text-sm font-medium">Enterprise Admin</span>
              </div>
              <div className="flex items-center gap-2">
                <Building className="w-4 h-4" />
                <span className="text-sm font-medium">AGENCY Plan</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Profile Form */}
      <div className="bg-[#151922] rounded-[0.6906rem] border border-[#2E3542] p-8">
        <div className="flex items-center gap-3 mb-8">
          <User className="w-6 h-6 text-[#F2686C]" />
          <h2 className="text-2xl font-bold text-[#F8FAFC]">Personal Information</h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Profile Picture Section */}
          <div className="space-y-6">
            <div className="text-center">
              <h3 className="text-lg font-semibold text-[#F8FAFC] mb-4">Profile Picture</h3>
              <ProfilePic />
              {!close && <Upload setClose={setClose} />}
              {image && <Preview image={image} setImage={setImage} setClose={setClose} />}
              
              <button
                onClick={() => setClose(false)}
                className="mt-4 flex items-center gap-2 mx-auto bg-[#E5484D]/15 hover:bg-[#E5484D]/25 text-[#F2686C] px-4 py-2 rounded-lg font-medium transition-colors"
              >
                <Edit3 className="w-4 h-4" />
                Change Picture
              </button>
            </div>

            {/* Agency Info */}
            <div className="bg-[#E5484D]/10 rounded-xl p-6">
              <h4 className="font-bold text-[#F8FAFC] mb-4 flex items-center gap-2">
                <Building className="w-5 h-5 text-[#F2686C]" />
                Agency Status
              </h4>
              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-[#9AA4B2]">Account Type</span>
                  <span className="font-medium text-[#F2686C]">Enterprise Admin</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[#9AA4B2]">Plan</span>
                  <span className="font-medium text-[#F2686C]">AGENCY</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[#9AA4B2]">Status</span>
                  <span className="font-medium text-[#32D583]">Active</span>
                </div>
              </div>
            </div>
          </div>

          {/* Form Fields */}
          <div className="lg:col-span-2 space-y-6">
            <form onSubmit={handleSubmit} className="space-y-6">
              {/* Name Fields */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                    First Name *
                  </label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                    <input
                      type="text"
                      value={firstname}
                      onChange={handleFirstNameChange}
                      className="w-full pl-10 pr-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D] transition-all duration-300"
                      style={{ borderColor: firstNameColor }}
                      placeholder="Enter your first name"
                      required
                    />
                  </div>
                  {!firstNameStatus && (
                    <p className="text-red-500 text-xs mt-1">Please enter a valid first name (min 2 characters, letters only)</p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                    Last Name *
                  </label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                    <input
                      type="text"
                      value={lastname}
                      onChange={handleLastNameChange}
                      className="w-full pl-10 pr-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D] transition-all duration-300"
                      style={{ borderColor: lastNameColor }}
                      placeholder="Enter your last name"
                      required
                    />
                  </div>
                  {!lastNameStatus && (
                    <p className="text-red-500 text-xs mt-1">Please enter a valid last name (min 2 characters, letters only)</p>
                  )}
                </div>
              </div>

              {/* Contact Fields */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                    Phone Number *
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                    <input
                      type="tel"
                      value={phone}
                      onChange={handlePhoneChange}
                      className="w-full pl-10 pr-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D] transition-all duration-300"
                      style={{ borderColor: phoneColor }}
                      placeholder="Enter 10-digit phone number"
                      required
                    />
                  </div>
                  {!phoneStatus && (
                    <p className="text-red-500 text-xs mt-1">Please enter a valid 10-digit phone number</p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                    WhatsApp Number *
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                    <input
                      type="tel"
                      value={whatsapp}
                      onChange={handleWhatsappChange}
                      className="w-full pl-10 pr-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D] transition-all duration-300"
                      style={{ borderColor: whatsappColor }}
                      placeholder="Enter WhatsApp number"
                      required
                    />
                  </div>
                  {!whatsappStatus && (
                    <p className="text-red-500 text-xs mt-1">Please enter a valid 10-digit WhatsApp number</p>
                  )}
                </div>
              </div>

              {/* Email Field */}
              <div>
                <label className="block text-sm font-medium text-[#D5DAE1] mb-2">
                  Email Address *
                </label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                  <input
                    type="email"
                    value={email}
                    onChange={handleEmailChange}
                    className="w-full pl-10 pr-4 py-3 border border-[#2E3542] rounded-lg bg-[#1B202A] text-[#F8FAFC] placeholder-[#6F7887] focus:outline-none focus:ring-2 focus:ring-[#E5484D]/20 focus:border-[#E5484D] transition-all duration-300"
                    style={{ borderColor: emailColor }}
                    placeholder="Enter your email address"
                    required
                  />
                </div>
                {!emailStatus && (
                  <p className="text-red-500 text-xs mt-1">Please enter a valid email address</p>
                )}
              </div>

              {/* Submit Button */}
              <div className="flex justify-end pt-6">
                <button
                  ref={submitBtn}
                  type="submit"
                  disabled={loading}
                  className="flex items-center gap-2 bg-[#E5484D] hover:bg-[#DC3E42] disabled:opacity-60 text-white px-8 py-3 rounded-lg font-medium transition-colors"
                >
                  {loading ? (
                    <>
                      <BeatLoader color="#ffffff" size={8} />
                      Updating...
                    </>
                  ) : (
                    <>
                      <Edit3 className="w-4 h-4" />
                      Update Profile
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}