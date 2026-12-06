export async function recordAuditLog(
    executor,
    { actorUserId = null, actorRole = 'user', action, targetType = null, targetId = null, ipAddress = null, metadata = {} }
) {
    await executor.query(
        `
        INSERT INTO audit_logs (
            actor_user_id,
            actor_role,
            action,
            target_type,
            target_id,
            ip_address,
            metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        `,
        [
            actorUserId,
            actorRole,
            action,
            targetType,
            targetId ? String(targetId) : null,
            ipAddress,
            JSON.stringify(metadata),
        ]
    );
}
