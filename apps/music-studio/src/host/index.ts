import { createPhoneHost } from "./phone";
import { createStandaloneHost } from "./standalone";

export const musicStudioHost = createPhoneHost() ?? createStandaloneHost();
