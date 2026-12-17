import type { RuntimeAPI } from "./dotnet/native/dotnet.js";

type AssemblyBytes = ArrayBuffer | ArrayBufferView;

/**
 * Loads managed IL assemblies into an already-started .NET WebAssembly runtime.
 *
 * This uses the runtime's lazy-assembly path. The asset is registered in the
 * runtime configuration with an in-memory buffer, then INTERNAL.loadLazyAssembly
 * performs the managed load. This works after startup; mono_wasm_add_assembly
 * does not, because that native API is only valid before the runtime starts.
 */
export default class DynamicLoader {
    private readonly runtime: RuntimeAPI;
    private generatedName = 0;

    constructor(runtime: RuntimeAPI) {
        if (!runtime) {
            throw new TypeError("A running .NET runtime instance is required.");
        }

        this.runtime = runtime;
    }

    /**
     * Downloads a managed assembly from a URL or browser-accessible filepath,
     * then loads it after runtime startup.
     *
     * @param filePath URL or relative path that fetch() can access.
     * @returns Whether the runtime loaded the assembly (false means already loaded).
     */
    async loadAssemblyFromFilePath(filePath: string): Promise<boolean> {
        if (typeof filePath !== "string" || filePath.trim().length === 0) {
            throw new TypeError("filePath must be a non-empty URL or relative path.");
        }

        const response = await fetch(filePath);
        if (!response.ok) {
            throw new Error(
                `Failed to fetch assembly "${filePath}": ${response.status} ${response.statusText}`
            );
        }

        const cleanPath = filePath.split(/[?#]/, 1)[0];
        const fileName = cleanPath.substring(cleanPath.lastIndexOf("/") + 1);
        if (!fileName) {
            throw new Error("The filepath must include an assembly filename.");
        }

        return this.loadAssemblyFromBytes(await response.arrayBuffer(), fileName);
    }

    /**
     * Loads a managed assembly directly from its in-memory bytes.
     *
     * @param source PE/Webcil assembly bytes.
     * @param assemblyFileName Name used to register the in-memory lazy asset.
     *                         Optional; a unique .dll name is generated when omitted.
     * @returns Whether the runtime loaded the assembly (false means already loaded).
     */
    async loadAssemblyFromBytes(
        source: AssemblyBytes,
        assemblyFileName = `dynamic-assembly-${++this.generatedName}.dll`
    ): Promise<boolean> {
        if (!(source instanceof ArrayBuffer) && !ArrayBuffer.isView(source)) {
            throw new TypeError("source must be an ArrayBuffer or an ArrayBufferView.");
        }

        if (typeof assemblyFileName !== "string" || assemblyFileName.trim().length === 0) {
            throw new TypeError("assemblyFileName must be a non-empty filename.");
        }

        const fileName = assemblyFileName.split(/[?#]/, 1)[0].split("/").pop()!;
        if (!fileName || (!fileName.endsWith(".dll") && !fileName.endsWith(".wasm"))) {
            throw new TypeError("assemblyFileName must end in .dll or .wasm.");
        }

        const view = source instanceof ArrayBuffer
            ? new Uint8Array(source)
            : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);

        if (view.byteLength === 0) {
            throw new TypeError("Assembly bytes cannot be empty.");
        }

        // Copy the exact view range into a standalone ArrayBuffer.
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        const buffer = copy.buffer as ArrayBuffer;

        const config = this.runtime.getConfig();
        if (!config.resources) {
            config.resources = {} as NonNullable<typeof config.resources>;
        }

        const lazyAssemblies = config.resources.lazyAssembly ??= [];
        const asset = {
            name: fileName,
            virtualPath: fileName,
            buffer,
        } as (typeof lazyAssemblies)[number];

        // Replace an existing declaration with the supplied in-memory bytes,
        // otherwise add a new runtime-only lazy asset.
        const existingIndex = lazyAssemblies.findIndex(
            item => item.virtualPath === fileName || item.name === fileName
        );
        if (existingIndex >= 0) {
            lazyAssemblies[existingIndex] = asset;
        } else {
            lazyAssemblies.push(asset);
        }

        return this.runtime.INTERNAL.loadLazyAssembly(fileName);
    }
}

export { DynamicLoader };
