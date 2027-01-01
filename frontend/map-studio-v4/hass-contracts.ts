/** Home Assistant supplies these objects to the panel. Fields can arrive in separate updates. */
export interface HassEntityLike {
  readonly last_updated?: string;
  readonly last_reported?: string;
  readonly state: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface HassLike {
  readonly connection?: import("./workspace-transport").WorkspaceConnection;
  readonly connected?: boolean;
  readonly language?: string;
  readonly selectedLanguage?: string;
  readonly dockedSidebar?: string;
  readonly kioskMode?: boolean;
  /** The user's number and date formatting; `time_zone: "server"` means config.time_zone. */
  readonly locale?: { readonly language?: string; readonly time_zone?: string };
  readonly config?: { readonly state?: string; readonly time_zone?: string; readonly unit_system?: { readonly length?: string } };
  /** Home Assistant's theme state; `darkMode` is the mode its frontend shows. */
  readonly themes?: { readonly darkMode?: boolean };
  readonly states?: Readonly<Record<string, HassEntityLike>>;
  /** Home Assistant's entity, device and area registries, as its frontend holds them. */
  readonly entities?: Readonly<Record<string, {
    readonly device_id?: string | null; readonly area_id?: string | null;
    readonly platform?: string; readonly translation_key?: string | null;
  }>>;
  readonly devices?: Readonly<Record<string,
    Partial<Readonly<Record<"name" | "name_by_user" | "area_id", string | null>>>
    & { readonly config_entries?: readonly string[] }>>;
  readonly areas?: Readonly<Record<string, { readonly name?: string }>>;
  readonly user?: {
    readonly id?: string;
    readonly is_admin?: boolean;
  };
  readonly auth?: {
    readonly external?: { readonly config?: { readonly hasSidebar?: boolean } };
    readonly accessToken?: string;
    readonly data?: { readonly access_token?: string };
  };
  readonly fetchWithAuth?: (path: string, init?: RequestInit) => Promise<Response>;
  readonly hassUrl?: (path: string) => string;
  readonly callService?: (
    domain: string,
    service: string,
    data?: Readonly<Record<string, unknown>>,
    target?: Readonly<Record<string, unknown>>,
    notifyOnError?: boolean,
    returnResponse?: boolean,
  ) => Promise<unknown>;
  readonly localize?: (key: string, placeholders?: Record<string, unknown>) => string;
  readonly loadBackendTranslation?: (
    category: string,
    integration?: string | readonly string[],
    configFlow?: boolean,
  ) => Promise<unknown>;
}

export interface PanelLike {
  readonly config?: Readonly<Record<string, unknown>>;
}

export interface RouteLike {
  readonly path?: string;
  readonly prefix?: string;
}
