/** The file's first 8 bytes. */
export declare const SLICE_FIELD_MAGIC = "MSLFIELD";
export declare const SLICE_FIELD_FORMAT = "muon3d.slice-field";
export declare const SLICE_FIELD_VERSION = 1;
/** layerIndex of a voxel with no material. */
export declare const SLICE_FIELD_NO_LAYER = 65535;
/** rasterDirection of a voxel with no extrusion. */
export declare const SLICE_FIELD_NO_DIRECTION = -128;
/** infillPattern of a voxel with no sparse infill. */
export declare const SLICE_FIELD_NO_PATTERN = 0;
export type SliceFieldArrayType = 'u8' | 'i8' | 'u16' | 'f32';
/** The per-voxel arrays, in file order. */
export declare const SLICE_FIELD_ARRAYS: {
    /** Volume fraction of perimeters (walls, overhang walls, gap fill), 0-255 for 0-1. */
    readonly wallFraction: "u8";
    /** Volume fraction of solid infill (internal solid, top, bottom, bridges), 0-255 for 0-1. */
    readonly skinFraction: "u8";
    /** Volume fraction of the sparse-infill region, 0-255 for 0-1. */
    readonly infillFraction: "u8";
    /** The sparse infill's density in that region, %. 0 where infillFraction is 0. */
    readonly infillDensity: "u8";
    /** Id in header.infillPatterns of the sparse infill there; 0 (none) where infillFraction is 0. */
    readonly infillPattern: "u8";
    /** Dominant raster direction in XY, degrees from +X ÷ 2, in [-45, 44] (lines: 0° ≡ 180°); -128 none. */
    readonly rasterDirection: "i8";
    /** The layer the voxel's centre is printed in; 65535 where the voxel has no material. */
    readonly layerIndex: "u16";
    /** Optional: mean time the material was laid, seconds from the print's start (volume-weighted); NaN none. */
    readonly depositionTime: "f32";
};
export type SliceFieldArrayName = keyof typeof SLICE_FIELD_ARRAYS;
export interface SliceFieldArrayInfo {
    type: SliceFieldArrayType;
    /** Byte offset from the start of the file; a multiple of 8. */
    offset: number;
    /** Values: dims[0] * dims[1] * dims[2]. */
    length: number;
}
export interface SliceFieldPattern {
    id: number;
    /** Orca's sparse_infill_pattern value ('gyroid', 'grid', …); 'none' for id 0. */
    name: string;
}
export interface SliceFieldObject {
    name: string;
    wallLoops: number;
    infillDensity: number;
    infillPattern: number;
}
/**
 * Which way gravity points during the print, relative to the build direction (the way layers stack). A normal
 * printer: against it. The Muon3D M1 prints upside down, the part hanging from the plate: along it.
 */
export type SliceFieldGravity = 'along_build' | 'against_build';
/**
 * The printer's gravity, from its machine preset's `printer_notes`: a line `gravity = along_build` or
 * `gravity = against_build` (docs/PROFILES.md). null when the preset does not say: never assumed either way.
 */
export declare function printerGravity(printerNotes: string | readonly string[] | undefined): SliceFieldGravity | null;
export interface SliceFieldHeader {
    format: typeof SLICE_FIELD_FORMAT;
    version: number;
    units: 'mm';
    /** Bed coordinates of the grid's minimum corner (the corner of voxel [0, 0, 0]). */
    origin: [number, number, number];
    /** Edge of a (cubic) voxel, mm: 1 by default, 0.5 optional. */
    voxelSize: number;
    /** Voxels along x, y, z. Voxel [i, j, k] is value i + dims[0] * (j + dims[1] * k): x fastest. */
    dims: [number, number, number];
    /** The direction layers stack in, a unit vector in the grid's frame. */
    buildDirection: [number, number, number];
    /** Gravity during the print, relative to buildDirection, from the printer profile; null when it does not say. */
    gravity: SliceFieldGravity | null;
    material: {
        type: string;
        name: string | null;
        vendor: string | null;
    };
    /** The process's layer height and first layer height, mm. */
    layerHeight: number;
    firstLayerHeight: number;
    layerCount: number;
    /** Top of each layer, mm from the bed: layer n spans (layerZ[n - 1], layerZ[n]] (layer 0 from 0). */
    layerZ: number[];
    infillPatterns: SliceFieldPattern[];
    objects: SliceFieldObject[];
    /** Where each array is in the file. depositionTime may be absent. */
    arrays: Partial<Record<SliceFieldArrayName, SliceFieldArrayInfo>>;
    /** Who wrote it, e.g. "Muon3D Slicer Engine 0.3.1". */
    generator?: string;
}
export interface SliceFieldArrays {
    wallFraction: Uint8Array;
    skinFraction: Uint8Array;
    infillFraction: Uint8Array;
    infillDensity: Uint8Array;
    infillPattern: Uint8Array;
    rasterDirection: Int8Array;
    layerIndex: Uint16Array;
    depositionTime?: Float32Array;
}
export interface SliceField extends SliceFieldArrays {
    header: SliceFieldHeader;
}
/** A header before encodeSliceField adds the array table. */
export type SliceFieldDescription = Omit<SliceFieldHeader, 'arrays' | 'format' | 'version' | 'units'>;
/** The voxel count of a header's grid. */
export declare const sliceFieldVoxels: (h: Pick<SliceFieldHeader, "dims">) => number;
/** The index of voxel [i, j, k] in each array. */
export declare const sliceFieldIndex: (h: Pick<SliceFieldHeader, "dims">, i: number, j: number, k: number) => number;
/** Writes the file: magic, u32 LE header length, u32 0, the header's JSON (space-padded to 8 bytes), the arrays. */
export declare function encodeSliceField(description: SliceFieldDescription, arrays: SliceFieldArrays): Uint8Array;
/** True when the bytes start like a slice field. */
export declare function isSliceField(bytes: Uint8Array): boolean;
/** Reads just the header. */
export declare function readSliceFieldHeader(bytes: Uint8Array): SliceFieldHeader;
/**
 * Reads a slice field. The arrays are views of `bytes` where alignment allows (copies otherwise), so keep
 * `bytes` unchanged while they are in use. An array the file lacks is undefined (only depositionTime may be).
 */
export declare function decodeSliceField(bytes: Uint8Array): SliceField;
