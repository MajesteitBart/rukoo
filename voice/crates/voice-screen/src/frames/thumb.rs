//! The 1/8-scale luma thumbnail of a frame, made on the GPU: the frame goes into mip 0 of a texture with a
//! mip chain, `GenerateMips` averages it down, and only mip 3 (240 x 135 for 1080p, about 130 KB) is read
//! back.

use voice_screen_files::frames::Thumb;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11ShaderResourceView, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
    D3D11_RESOURCE_MISC_GENERATE_MIPS,
};

use super::luma_of;
use crate::capture::d3d::D3D;
use crate::capture::Texture;
use crate::platform::{PlatformError, Thumbs};

/// Mip 3: an eighth of each side.
const LEVEL: u32 = 3;

pub struct Thumbnailer {
    d3d: D3D,
    mips: ID3D11Texture2D,
    view: ID3D11ShaderResourceView,
    staging: ID3D11Texture2D,
    width: u32,
    height: u32,
    thumb_width: u32,
    thumb_height: u32,
}

impl Thumbnailer {
    pub fn new(d3d: &D3D, width: u32, height: u32) -> windows::core::Result<Thumbnailer> {
        let mut desc = d3d.texture_desc(width, height);
        desc.MipLevels = LEVEL + 1;
        desc.BindFlags = (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32;
        desc.MiscFlags = D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32;
        let mips = d3d.make(&desc, None)?;
        let mut view = None;
        unsafe { d3d.device.CreateShaderResourceView(&mips, None, Some(&mut view))? };
        let view = view.ok_or_else(windows::core::Error::empty)?;
        let (thumb_width, thumb_height) = ((width >> LEVEL).max(1), (height >> LEVEL).max(1));
        let staging = d3d.staging(thumb_width, thumb_height)?;
        Ok(Thumbnailer { d3d: d3d.clone(), mips, view, staging, width, height, thumb_width, thumb_height })
    }
}

impl Thumbs for Thumbnailer {
    type Picture = Texture;

    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn thumb(&mut self, picture: &Texture) -> Result<Thumb, PlatformError> {
        let context = &self.d3d.context;
        let (w, h) = (self.thumb_width, self.thumb_height);
        // The frame into mip 0, the chain averaged down, and mip 3 into the small staging texture to map.
        unsafe {
            context.CopySubresourceRegion(&self.mips, 0, 0, 0, 0, &picture.0, 0, None);
            context.GenerateMips(&self.view);
            context.CopySubresourceRegion(&self.staging, 0, 0, 0, 0, &self.mips, LEVEL, None);
        }
        let mut luma = vec![0u8; (w * h) as usize];
        self.d3d.map_rows(&self.staging, w, h, |y, row| {
            for (x, px) in row.chunks_exact(4).enumerate() {
                luma[y * w as usize + x] = luma_of(px[0], px[1], px[2]);
            }
        })?;
        Ok(Thumb { width: w, height: h, luma })
    }
}
