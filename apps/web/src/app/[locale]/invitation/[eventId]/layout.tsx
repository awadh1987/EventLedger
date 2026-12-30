export function generateStaticParams() {
  return [{ eventId: '_' }];
}

export default function InvitationEventLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
