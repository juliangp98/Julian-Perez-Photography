// The messages on a page of the portal: the box to write to Julian (none in
// "View as client") and the thread (`children`). On a project's page they stand
// one over the other in a column; on a booking's, which has the page's width,
// side by side (`wide`).
//
// The box files on `box.record`, a booking's current session on a booking's page
// (with its booking's id, so the route can file on the session that's current
// when it's sent), and its writing help writes as the reader on that project: for
// the partner, their own name, with the client as their partner.

import type { ReactNode } from "react";
import PortalMessageBox from "@/components/messages/PortalMessageBox";
import PartHeading from "@/components/portal/PartHeading";
import type { ClientRecordSafe, PortalViewer } from "@/lib/clients";
import { serviceTitle } from "@/lib/services-data";

export default function MessagesSection({
  box,
  aiEnabled,
  wide = false,
  className = "",
  children,
}: {
  box?: { record: ClientRecordSafe; as: PortalViewer["as"]; status: string; bookingId?: string };
  aiEnabled: boolean;
  wide?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const asPartner = box?.as === "partner";
  return (
    <section
      id="messages"
      tabIndex={-1}
      aria-labelledby="messages-heading"
      className={`lands min-w-0 outline-none ${className}`.trim()}
    >
      <PartHeading id="messages-heading">Messages</PartHeading>
      <div className={wide && box ? "mt-3 grid items-start gap-x-18 gap-y-7 lg:grid-cols-2" : "mt-3 space-y-7"}>
        {box && (
          <PortalMessageBox
            projectId={box.record.id}
            bookingId={box.bookingId}
            aiEnabled={aiEnabled}
            service={serviceTitle(box.record.serviceType)}
            assistContext={{
              clientName: (asPartner ? box.record.partnerName : box.record.clientName) || undefined,
              details: [
                { label: "Event date", value: box.record.eventDate ?? "" },
                { label: "Project status", value: box.status },
                { label: "Project name", value: box.record.projectName ?? "" },
                { label: "Partner name", value: (asPartner ? box.record.clientName : box.record.partnerName) ?? "" },
              ].filter((d) => d.value),
            }}
          />
        )}
        <div className="min-w-0">{children}</div>
      </div>
    </section>
  );
}
