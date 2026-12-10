import type { Prisma } from "@prisma/client";

import type { Role } from "@/lib/types";

export type Viewer = {
  userId: string;
  role: Role;
  clientId?: string | null;
};

export function viewerFrom(ctx: { user: { id: string }; role: Role; clientId?: string | null }): Viewer {
  return { userId: ctx.user.id, role: ctx.role, clientId: ctx.clientId };
}

export function clientScope(workspaceId: string, viewer: Viewer): Prisma.ClientWhereInput {
  switch (viewer.role) {
    case "SUPER_ADMIN":
    case "ADMIN":
      return { workspaceId };
    case "STAFF":
      return { workspaceId, assignments: { some: { userId: viewer.userId } } };
    case "CLIENT":
      return { workspaceId, id: viewer.clientId ?? "missing-client" };
    default: {
      const exhaustive: never = viewer.role;
      return exhaustive;
    }
  }
}
