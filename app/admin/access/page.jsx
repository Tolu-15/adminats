'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../../lib/supabaseClient';
import { useAdminGuard } from '../../../lib/useAdminGuard';
import Sidebar from '../../../components/Sidebar';

const ACTION_ORDER = ['view', 'create', 'edit', 'delete', 'approve', 'export', 'manage'];

export default function AccessManagementPage() {
  const session = useAdminGuard();
  const [data, setData] = useState({ users: [], roles: [], permissions: [], rolePermissions: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('users');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [inviteRole, setInviteRole] = useState('');
  const [roleName, setRoleName] = useState('');
  const [roleDescription, setRoleDescription] = useState('');
  const [selectedPermissions, setSelectedPermissions] = useState([]);
  const [editingRole, setEditingRole] = useState(null);
  const [overrideUser, setOverrideUser] = useState(null);
  const [overrideValues, setOverrideValues] = useState({});

  const permissionGroups = useMemo(() => {
    const groups = {};
    data.permissions.forEach(permission => {
      (groups[permission.module_key] ||= []).push(permission);
    });
    return groups;
  }, [data.permissions]);

  async function api(path, options = {}) {
    const { data: authData } = await supabase.auth.getSession();
    const token = authData.session?.access_token || session?.access_token;
    const response = await fetch(path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Request failed.');
    return payload;
  }

  async function load() {
    setLoading(true);
    setError('');
    try {
      const payload = await api('/api/admin/access');
      setData(payload);
      if (!inviteRole && payload.roles?.length) setInviteRole(payload.roles[0].id);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (session) load();
  }, [session]);

  function togglePermission(moduleKey, actionKey) {
    const key = `${moduleKey}:${actionKey}`;
    setSelectedPermissions(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  }

  function startEditRole(role) {
    const assigned = data.rolePermissions
      .filter(item => item.role_id === role.id && item.permission)
      .map(item => `${item.permission.module_key}:${item.permission.action_key}`);
    setEditingRole(role);
    setRoleName(role.name);
    setRoleDescription(role.description || '');
    setSelectedPermissions(assigned);
    setTab('roles');
  }

  async function saveRole(event) {
    event.preventDefault();
    setSaving(true); setError(''); setNotice('');
    try {
      if (editingRole) {
        await api('/api/admin/access', { method: 'PATCH', body: JSON.stringify({ action: 'update_role', role_id: editingRole.id, name: roleName, description: roleDescription, permissions: selectedPermissions.map(key => { const [module_key, action_key] = key.split(':'); return { module_key, action_key }; }) }) });
      } else {
        await api('/api/admin/access', { method: 'POST', body: JSON.stringify({ action: 'create_role', name: roleName, description: roleDescription, permissions: selectedPermissions.map(key => { const [module_key, action_key] = key.split(':'); return { module_key, action_key }; }) }) });
      }
      setNotice(editingRole ? 'Role updated.' : 'Role created.');
      setEditingRole(null); setRoleName(''); setRoleDescription(''); setSelectedPermissions([]);
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function inviteUser(event) {
    event.preventDefault();
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await api('/api/admin/access', { method: 'POST', body: JSON.stringify({ action: 'create_user', email, full_name: fullName, role_id: inviteRole }) });
      setEmail(''); setFullName('');
      setCreatedCredentials({ email: result.user.email, password: result.temporary_password });
      setNotice('Staff account created. Copy the temporary password and share it securely with the staff member.');
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function changeRole(userId, roleId) {
    setSaving(true); setError(''); setNotice('');
    try {
      await api('/api/admin/access', { method: 'PATCH', body: JSON.stringify({ action: 'assign_role', user_id: userId, role_id: roleId }) });
      setNotice('User role updated.');
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function toggleActive(user) {
    setSaving(true); setError(''); setNotice('');
    try {
      await api('/api/admin/access', { method: 'PATCH', body: JSON.stringify({ action: 'set_active', user_id: user.id, is_active: !user.is_active }) });
      setNotice(user.is_active ? 'Account deactivated.' : 'Account activated.');
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  function openOverrides(user) {
    setOverrideUser(user);
    const values = {};
    (user.overrides || []).forEach(item => {
      if (item.permission) values[`${item.permission.module_key}:${item.permission.action_key}`] = item.effect;
    });
    setOverrideValues(values);
  }

  async function saveOverrides() {
    setSaving(true); setError(''); setNotice('');
    try {
      const overrides = Object.entries(overrideValues).map(([key, effect]) => {
        const [module_key, action_key] = key.split(':');
        return { module_key, action_key, effect };
      });
      await api('/api/admin/access', { method: 'PATCH', body: JSON.stringify({ action: 'set_overrides', user_id: overrideUser.id, overrides }) });
      setNotice('Individual permissions saved.');
      setOverrideUser(null);
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  async function deleteRole(role) {
    if (!window.confirm(`Delete the role "${role.name}"? It must not be assigned to any users.`)) return;
    setSaving(true); setError(''); setNotice('');
    try {
      await api(`/api/admin/access?role_id=${encodeURIComponent(role.id)}`, { method: 'DELETE' });
      setNotice('Role deleted.');
      await load();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  if (session === undefined || loading) {
    return <div className="admin-shell"><Sidebar /><div className="admin-main"><div className="admin-content"><p className="muted">Loading access management…</p></div></div></div>;
  }

  

  return (
    <div className="admin-shell">
      <Sidebar />
      <main className="admin-main">
        <div className="admin-topbar">
          <div className="admin-topbar-title"><i className="fa-solid fa-user-shield" style={{ marginRight: 10, color: 'var(--gold)' }} />Access Management</div>
          <div className="admin-topbar-right"><span className="muted text-sm">{session?.user?.email}</span></div>
        </div>
        <div className="admin-content">
          <div style={{ marginBottom: 22 }}>
            <h1 style={{ fontSize: '1.45rem', color: 'var(--navy)', marginBottom: 6 }}>Users, roles & permissions</h1>
            <p className="muted text-sm">Create staff accounts and define exactly which ATS modules and actions each role can use. Role names are fully customizable.</p>
          </div>
          {error && <div className="card" role="alert" style={{ borderLeft: '4px solid #dc2626', marginBottom: 16, color: '#991b1b' }}>{error}</div>}
          {notice && <div className="card" role="status" style={{ borderLeft: '4px solid #059669', marginBottom: 16, color: '#065f46' }}>{notice}</div>}
          {createdCredentials && <div className="card" style={{ borderLeft: '4px solid #059669', marginBottom: 16 }}>
            <strong>Temporary sign-in details</strong>
            <p className="text-sm" style={{ marginTop: 8 }}>Email: {createdCredentials.email}</p>
            <p className="text-sm">Temporary password: <code>{createdCredentials.password}</code></p>
            <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: 10 }} onClick={() => navigator.clipboard.writeText(`Email: ${createdCredentials.email}\nPassword: ${createdCredentials.password}`)}>Copy credentials</button>
            <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: 10, marginLeft: 8 }} onClick={() => setCreatedCredentials(null)}>Dismiss</button>
          </div>}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
            {[['users','Users'],['roles','Roles & Permissions']].map(([key,label]) => <button key={key} className={`btn btn-sm ${tab === key ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab(key)}>{label}</button>)}
          </div>

          {tab === 'users' && <>
            <section className="card" style={{ marginBottom: 20 }}>
              <h2 style={{ fontSize: '1.05rem', marginBottom: 14, color: 'var(--navy)' }}>Create staff account</h2>
              <form onSubmit={inviteUser} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12, alignItems: 'end' }}>
                <label className="text-sm">Full name<input className="input" value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Staff member name" required /></label>
                <label className="text-sm">Email address<input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" required /></label>
                <label className="text-sm">Role<select className="input" value={inviteRole} onChange={e => setInviteRole(e.target.value)} required><option value="">Select role</option>{data.roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
                <button className="btn btn-primary" disabled={saving || !inviteRole}>{saving ? 'Creating…' : 'Create account'}</button>
              </form>
            </section>

            <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--line)' }}><h2 style={{ fontSize: '1rem', color: 'var(--navy)' }}>ATS users ({data.users.length})</h2></div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760, fontSize: '.88rem' }}>
                  <thead><tr style={{ background: 'var(--paper)', textAlign: 'left' }}>{['User','Assigned role','Status','Last sign in','Access'].map(item => <th key={item} style={{ padding: '12px 14px' }}>{item}</th>)}</tr></thead>
                  <tbody>
                    {data.users.map(user => <tr key={user.id} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '12px 14px' }}><strong>{user.full_name || '—'}</strong><div className="muted text-sm">{user.email}</div></td>
                      <td style={{ padding: '12px 14px' }}><select className="input" value={user.role?.id || ''} disabled={saving || user.id === session?.user?.id} onChange={e => changeRole(user.id,e.target.value)}><option value="">No role</option>{data.roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></td>
                      <td style={{ padding: '12px 14px' }}><span className={user.is_active ? 'badge badge-success' : 'badge badge-danger'}>{user.is_active ? 'Active' : 'Inactive'}</span></td>
                      <td style={{ padding: '12px 14px' }} className="muted">{user.last_sign_in_at ? new Date(user.last_sign_in_at).toLocaleDateString() : 'Never'}</td>
                      <td style={{ padding: '12px 14px' }}><div style={{ display: 'flex', gap: 6 }}><button className="btn btn-outline btn-sm" disabled={saving || user.id === session?.user?.id} onClick={() => openOverrides(user)}>Overrides</button><button className="btn btn-outline btn-sm" disabled={saving || user.id === session?.user?.id} onClick={() => toggleActive(user)}>{user.is_active ? 'Deactivate' : 'Activate'}</button></div></td>
                    </tr>)}
                    {!data.users.length && <tr><td colSpan={5} className="muted" style={{ padding: 30, textAlign: 'center' }}>No users found.</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          </>}

          {tab === 'roles' && <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, .8fr) minmax(320px, 1.4fr)', gap: 18, alignItems: 'start' }}>
            <section className="card">
              <h2 style={{ fontSize: '1.05rem', color: 'var(--navy)', marginBottom: 14 }}>{editingRole ? 'Edit role' : 'Create custom role'}</h2>
              <form onSubmit={saveRole}>
                <label className="text-sm">Role name<input className="input" value={roleName} onChange={e => setRoleName(e.target.value)} placeholder="e.g. Department Assistant" required /></label>
                <label className="text-sm" style={{ display: 'block', marginTop: 12 }}>Description<textarea className="input" value={roleDescription} onChange={e => setRoleDescription(e.target.value)} rows={3} placeholder="Describe what this role is responsible for." /></label>
                <div style={{ display: 'flex', gap: 8, marginTop: 14 }}><button className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : editingRole ? 'Save changes' : 'Create role'}</button>{editingRole && <button type="button" className="btn btn-outline" onClick={() => { setEditingRole(null); setRoleName(''); setRoleDescription(''); setSelectedPermissions([]); }}>Cancel</button>}</div>
              </form>
              <div style={{ marginTop: 22, borderTop: '1px solid var(--line)', paddingTop: 14 }}>
                <h3 style={{ fontSize: '.9rem', marginBottom: 10 }}>Existing roles</h3>
                {data.roles.map(role => <div key={role.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '9px 0', borderBottom: '1px solid var(--line)' }}><div><strong className="text-sm">{role.name}</strong>{role.is_system && <div className="muted" style={{ fontSize: '.72rem' }}>System compatibility role</div>}</div><div style={{ display: 'flex', gap: 5 }}><button className="btn btn-outline btn-sm" onClick={() => startEditRole(role)}>Edit</button>{!role.is_system && <button className="btn btn-outline btn-sm" onClick={() => deleteRole(role)}>Delete</button>}</div></div>)}
              </div>
            </section>
            <section className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14 }}><h2 style={{ fontSize: '1.05rem', color: 'var(--navy)' }}>Module permissions</h2><span className="muted text-sm">{selectedPermissions.length} selected</span></div>
              <p className="muted text-sm" style={{ marginBottom: 14 }}>Select exactly what members of this role can do. Unselected actions are denied.</p>
              {Object.entries(permissionGroups).map(([moduleKey, permissions]) => <div key={moduleKey} style={{ borderTop: '1px solid var(--line)', padding: '12px 0' }}>
                <strong style={{ display: 'block', textTransform: 'capitalize', marginBottom: 8, color: 'var(--navy)' }}>{moduleKey.replaceAll('_',' ')}</strong>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 8 }}>
                  {permissions.sort((a,b) => ACTION_ORDER.indexOf(a.action_key)-ACTION_ORDER.indexOf(b.action_key)).map(permission => {
                    const key = `${permission.module_key}:${permission.action_key}`;
                    return <label key={permission.id} style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: '.82rem' }}><input type="checkbox" checked={selectedPermissions.includes(key)} onChange={() => togglePermission(permission.module_key,permission.action_key)} />{permission.action_key}</label>;
                  })}
                </div>
              </div>)}
            </section>
          </div>}
        </div>
      </main>

      {overrideUser && <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.55)', display: 'grid', placeItems: 'center', padding: 16 }}>
        <section className="card" style={{ width: 'min(760px,100%)', maxHeight: '85vh', overflowY: 'auto' }}>
          <h2 style={{ color: 'var(--navy)', marginBottom: 6 }}>Individual permission overrides</h2>
          <p className="muted text-sm" style={{ marginBottom: 14 }}>{overrideUser.email}. These settings override the assigned role. Deny always takes precedence over role permissions.</p>
          {Object.entries(permissionGroups).map(([moduleKey, permissions]) => <div key={moduleKey} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
            <strong style={{ textTransform: 'capitalize' }}>{moduleKey.replaceAll('_',' ')}</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 8, marginTop: 8 }}>
              {permissions.map(permission => {
                const key = `${permission.module_key}:${permission.action_key}`;
                return <label key={permission.id} className="text-sm">{permission.action_key}<select className="input" value={overrideValues[key] || 'inherit'} onChange={e => setOverrideValues(current => { const next = { ...current }; if (e.target.value === 'inherit') delete next[key]; else next[key] = e.target.value; return next; })}><option value="inherit">Use role setting</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label>;
              })}
            </div>
          </div>)}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}><button className="btn btn-outline" onClick={() => setOverrideUser(null)}>Cancel</button><button className="btn btn-primary" disabled={saving} onClick={saveOverrides}>{saving ? 'Saving…' : 'Save overrides'}</button></div>
        </section>
      </div>}
    </div>
  );
}
