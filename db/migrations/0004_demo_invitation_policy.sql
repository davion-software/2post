-- Las invitaciones de P1 ya incluían permisos de envío en su marca simulada.
WITH initialized AS (
  INSERT INTO agent_brand_policies (workspace_id, environment, brand_id, agent_id, autonomy)
  SELECT i.workspace_id, i.environment, i.brand_id, i.agent_id, 'direct'
  FROM test_provisioning i
  WHERE i.environment = 'test' AND EXISTS (
    SELECT 1 FROM access_grants g
    WHERE g.workspace_id = i.workspace_id AND g.environment = i.environment
      AND g.brand_id = i.brand_id AND g.agent_id = i.agent_id
      AND g.parent_grant_id IS NULL AND g.social_account_id IS NULL
      AND g.action IN ('publish', 'schedule') AND g.autonomy = 'direct'
      AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
  )
  ON CONFLICT (workspace_id, environment, brand_id, agent_id) DO NOTHING
  RETURNING id, workspace_id, environment
)
INSERT INTO audit_events (workspace_id, environment, resource_id, channel, action)
SELECT workspace_id, environment, id, 'operator', 'demo_policy_initialized' FROM initialized;
