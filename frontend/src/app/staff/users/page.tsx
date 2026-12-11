import { AccessNotice } from "@/components/AccessNotice";
import { StaffUsers } from "@/components/StaffUsers";
import { access } from "@/lib/roles";
import { getViewer } from "@/lib/viewer";

export const dynamic = "force-dynamic";

export default async function StaffUsersPage() {
  const a = access(await getViewer(), "staff");
  if (a !== "ok") return <AccessNotice access={a} returnTo="/staff/users" />;
  return <StaffUsers />;
}
