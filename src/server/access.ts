import type { Prisma } from "@prisma/client";

import type { Role } from "@/lib/types";

export type Viewer = {
  userId: string;
  role: Role;
};

export function viewerFrom(ctx: { user: { id: string }; role: Role }): Viewer {
  return { userId: ctx.user.id, role: ctx.role };
}

export function clientScope(workspaceId: string, viewer: Viewer): Prisma.ClientWhereInput {
  switch (viewer.role) {
    case "ADMIN":
      return { workspaceId };
    case "STAFF":
      return { workspaceId, assignments: { some: { userId: viewer.userId } } };
    default: {
      const exhaustive: never = viewer.role;
      return exhaustive;
    }
  }
}
