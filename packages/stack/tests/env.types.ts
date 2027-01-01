import { expectTypeOf } from "vite-plus/test";

import { ENV as clientEnv } from "../../../examples/fullstack/src/env-gen/client";
import { ENV as serverEnv } from "../../../examples/fullstack/src/env-gen/server";

expectTypeOf(clientEnv.CLIENT_PUBLIC_STATIC).toEqualTypeOf<string>();
expectTypeOf(clientEnv.CLIENT_PUBLIC_DYNAMIC).toEqualTypeOf<string>();
expectTypeOf(serverEnv.SERVER_PUBLIC_STATIC).toEqualTypeOf<string>();
expectTypeOf(serverEnv.SERVER_PUBLIC_DYNAMIC).toEqualTypeOf<string>();
expectTypeOf(serverEnv.SERVER_SECRET_STATIC).toEqualTypeOf<string>();
expectTypeOf(serverEnv.SERVER_SECRET_DYNAMIC).toEqualTypeOf<string>();
expectTypeOf(clientEnv).not.toHaveProperty("LOG_DIR");
expectTypeOf(clientEnv).not.toHaveProperty("SERVER_SECRET_STATIC");
expectTypeOf(clientEnv).not.toHaveProperty("SERVER_SECRET_DYNAMIC");
