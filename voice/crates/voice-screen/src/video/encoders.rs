//! The H.264 encoders Media Foundation knows on this computer.

use voice_screen_files::caps::EncoderInfo;
use windows::Win32::Media::MediaFoundation::{
    IMFActivate, MFMediaType_Video, MFT_ENUM_HARDWARE_VENDOR_ID_Attribute, MFT_FRIENDLY_NAME_Attribute,
    MFVideoFormat_H264, MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_ASYNCMFT, MFT_ENUM_FLAG_HARDWARE,
    MFT_ENUM_FLAG_SORTANDFILTER, MFT_ENUM_FLAG_SYNCMFT, MFT_REGISTER_TYPE_INFO,
};

use super::mf::Mf;

/// Hardware H.264 encoders, best first, such as NVENC.
pub fn hardware_h264(mf: &Mf) -> Vec<EncoderInfo> {
    list(mf, (MFT_ENUM_FLAG_HARDWARE.0 | MFT_ENUM_FLAG_SORTANDFILTER.0) as u32, true)
}

/// Hardware first, then software ones, such as Microsoft's "H264 Encoder MFT".
pub fn all_h264(mf: &Mf) -> Vec<EncoderInfo> {
    let mut all = hardware_h264(mf);
    let software = MFT_ENUM_FLAG_SYNCMFT.0 | MFT_ENUM_FLAG_ASYNCMFT.0 | MFT_ENUM_FLAG_SORTANDFILTER.0;
    all.extend(list(mf, software as u32, false));
    all
}

fn list(mf: &Mf, flags: u32, hardware: bool) -> Vec<EncoderInfo> {
    let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
    let found = mf.enum_transforms(MFT_CATEGORY_VIDEO_ENCODER, flags, &output).unwrap_or_else(|e| {
        crate::log(format_args!("listing H.264 encoders failed: {:#010x}", e.code().0));
        Vec::new()
    });
    let info = |activate: &IMFActivate| {
        let vendor = Mf::string_attribute(activate, &MFT_ENUM_HARDWARE_VENDOR_ID_Attribute);
        let name = Mf::string_attribute(activate, &MFT_FRIENDLY_NAME_Attribute);
        EncoderInfo {
            name: name.unwrap_or_else(|| "H.264 encoder".into()),
            hardware: hardware || vendor.is_some(),
            vendor,
        }
    };
    found.iter().map(info).collect()
}
