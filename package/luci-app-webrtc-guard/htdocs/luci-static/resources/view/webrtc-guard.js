'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require poll';
'require tools.widgets as widgets';

var helper = '/usr/libexec/webrtc-guard';
var updater = '/usr/libexec/webrtc-guard-update';

function loadCss() {
	if (document.getElementById('webrtc-guard-css'))
		return;
	document.head.appendChild(E('link', {
		id: 'webrtc-guard-css',
		rel: 'stylesheet',
		type: 'text/css',
		href: L.resource('view/webrtc-guard.css')
	}));
}

function getStatus() {
	return fs.exec(helper, ['status']).then(function(result) {
		if (result.code !== 0)
			throw new Error(result.stderr || '读取防护状态失败');
		return JSON.parse(result.stdout);
	});
}

function getUpdateStatus() {
	return fs.exec(updater, ['status']).then(function(result) {
		if (result.code !== 0)
			throw new Error(result.stderr || '读取更新状态失败');
		return JSON.parse(result.stdout);
	});
}

function counterFor(rules, comment) {
	var escaped = comment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	var match = String(rules || '').match(new RegExp('packets (\\d+) bytes (\\d+)[^\\n]*' + escaped));
	return match ? Number(match[1]) : 0;
}

function formatCount() {
	var parts = [];
	var i;
	for (i = 0; i < arguments.length; i += 2) {
		if (i + 1 >= arguments.length)
			break;
		parts.push(arguments[i] + ' ' + arguments[i + 1]);
	}
	return parts.join(' · ');
}

function protectionSummary(data) {
	if (data.error)
		return { text: '应用失败', kind: 'is-bad' };
	if (data.configured && data.active)
		return { text: '防护中', kind: 'is-ok' };
	if (data.configured && !data.active)
		return { text: '已启用，规则未加载', kind: 'is-warn' };
	if (!data.configured && data.active)
		return { text: '已关闭，规则仍在', kind: 'is-warn' };
	return { text: '未启用', kind: '' };
}

function modeLabel(mode) {
	return mode === 'strict' ? '严格' : '普通';
}

function updateSummary(update) {
	var result = update.result || 'never';
	var remote = update.remote || '';
	var installed = update.installed || '';
	if (result === 'up_to_date')
		return { text: '已是最新' + (installed ? '（' + installed + '）' : ''), kind: 'is-ok' };
	if (result === 'available')
		return { text: '可更新到 ' + (remote || '新版本'), kind: 'is-warn' };
	if (result === 'updated')
		return { text: '已更新到 ' + (installed || remote), kind: 'is-ok' };
	if (result === 'error')
		return { text: update.message || '检查失败', kind: 'is-bad' };
	return { text: '尚未检查' + (installed ? '（已安装 ' + installed + '）' : ''), kind: 'webrtc-guard-muted' };
}

function setState(el, summary) {
	el.textContent = summary.text;
	el.className = 'webrtc-guard-state ' + (summary.kind || '');
}

function validatePort(section, value) {
	if (!value)
		return true;
	if (!/^[1-9][0-9]{0,4}(-[1-9][0-9]{0,4})?$/.test(value))
		return '填写端口或范围，例如 3478、19302-19309';
	var parts = value.split('-').map(Number);
	return parts[0] <= 65535 && (parts.length === 1 ||
		(parts[1] <= 65535 && parts[0] <= parts[1])) ? true : '端口范围必须在 1–65535 内且升序';
}

return view.extend({
	render: function() {
		var m, s, o;
		var self = this;
		var busy = false;

		loadCss();

		var alertBox = E('div', { 'class': 'alert-message warning webrtc-guard-alert', 'hidden': '' });
		var versionEl = E('span', {}, '读取中…');
		var protectEl = E('span', { 'class': 'webrtc-guard-state' }, '读取中…');
		var interceptEl = E('span', {}, '—');
		var allowEl = E('span', {}, '—');
		var updateEl = E('span', { 'class': 'webrtc-guard-state' }, '读取中…');
		var rulesEl = E('pre', { 'class': 'webrtc-guard-rules' }, '尚无规则。');

		var kv = E('table', { 'class': 'table webrtc-guard-kv' }, [
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, '版本'),
				E('td', { 'class': 'td left' }, [versionEl])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, '防护'),
				E('td', { 'class': 'td left' }, [protectEl])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, '拦截'),
				E('td', { 'class': 'td left' }, [interceptEl])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, '放行'),
				E('td', { 'class': 'td left' }, [allowEl])
			])
		]);

		var refresh = function() {
			return Promise.all([getStatus(), getUpdateStatus()]).then(function(results) {
				var data = results[0];
				var update = results[1];
				var summary = protectionSummary(data);
				var extra = [];
				if (data.mode)
					extra.push(modeLabel(data.mode) + '模式');
				if (data.allow_cloudflare_tunnel)
					extra.push('Tunnel 放行开');
				if (data.allow_uu_remote)
					extra.push('UU 放行开');
				versionEl.textContent = data.version || update.installed || '未知';
				setState(protectEl, {
					text: extra.length ? summary.text + ' · ' + extra.join(' · ') : summary.text,
					kind: summary.kind
				});
				interceptEl.textContent = formatCount(
					'STUN', counterFor(data.rules, 'WebRTC Guard: STUN UDP'),
					'端口', counterFor(data.rules, 'WebRTC Guard: UDP ports') +
						counterFor(data.rules, 'WebRTC Guard: TCP ports')
				);
				allowEl.textContent = formatCount(
					'Tunnel UDP', counterFor(data.rules, 'WebRTC Guard: Cloudflare Tunnel UDP'),
					'Tunnel TCP', counterFor(data.rules, 'WebRTC Guard: Cloudflare Tunnel TCP'),
					'STUN 特征', counterFor(data.rules, 'WebRTC Guard: STUN bypass'),
					'UU 打洞', counterFor(data.rules, 'WebRTC Guard: UU Remote ICE'),
					'UU 中转', counterFor(data.rules, 'WebRTC Guard: UU Remote TURN')
				);
				setState(updateEl, updateSummary(update));
				rulesEl.textContent = data.rules || '没有活动规则。计数只反映拦截命中，不能证明不存在 IP 泄露。';
				if (data.error) {
					alertBox.hidden = false;
					alertBox.textContent = data.error;
				} else {
					alertBox.hidden = true;
					alertBox.textContent = '';
				}
			}).catch(function(error) {
				setState(protectEl, { text: '无法读取状态', kind: 'is-bad' });
				alertBox.hidden = false;
				alertBox.textContent = error.message;
			});
		};

		var runLocked = function(task) {
			if (busy)
				return Promise.resolve();
			busy = true;
			return task().then(function() {
				busy = false;
				return refresh();
			}, function(error) {
				busy = false;
				return refresh().then(function() {
					throw error;
				});
			});
		};

		var applyBtn = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': ui.createHandlerFn(self, function() {
				return runLocked(function() {
					return fs.exec(helper, ['apply']).then(function(result) {
						if (result.code !== 0)
							ui.addNotification(null, E('p', {}, result.stderr || '重新加载失败'), 'error');
						else
							ui.addNotification(null, E('p', {}, '已按当前保存的配置重新加载规则'), 'info');
					});
				});
			})
		}, '重新加载规则');

		var overview = E('div', { 'class': 'webrtc-guard-overview' }, [
			alertBox,
			kv,
			E('div', { 'class': 'webrtc-guard-actions' }, [applyBtn]),
			E('p', { 'class': 'webrtc-guard-note' },
				'改选项后用页面底部的「保存并应用」。' +
				'「重新加载规则」只安装已经保存的配置，不会写入未保存的修改。' +
				'启用前请在「网络 → 防火墙」关闭软硬件流量卸载。'),
			E('details', { 'class': 'webrtc-guard-diag' }, [
				E('summary', {}, 'nft 规则与计数'),
				rulesEl
			])
		]);

		m = new form.Map('webrtc-guard', 'WebRTC 防护',
			'拦截经过本路由器的 STUN/TURN 探测，降低网页获取真实出口 IP 的风险。' +
			'不能关闭浏览器 WebRTC，也不能识别 TCP 443 上的加密 TURN。');
		s = m.section(form.NamedSection, 'main', 'guard');
		s.addremove = false;
		s.tab('overview', '运行概况');
		s.tab('protect', '基础防护', '先选入口接口和模式，再保存。');
		s.tab('except', '端口与例外', '通话、打洞和 Tunnel 需要的放行放在这里。');
		s.tab('update', '软件更新', '更新源固定为本项目的 GitHub Releases。');

		o = s.taboption('overview', form.DummyValue, '_overview');
		o.rawhtml = true;
		o.readonly = true;
		o.title = '';
		o.renderWidget = function() {
			return overview;
		};

		o = s.taboption('protect', form.Flag, 'enabled', '启用防护');
		o.rmempty = false;
		o.default = '0';
		o.description = '关闭后移除本插件规则，其它防火墙策略不变。';

		o = s.taboption('protect', form.ListValue, 'mode', '防护模式');
		o.value('balanced', '普通：STUN 特征 + 常用端口');
		o.value('strict', '严格：再拦截未放行的 UDP');
		o.default = 'balanced';
		o.rmempty = false;
		o.description = '普通模式会影响 STUN/TURN 通话。严格模式还可能影响 HTTP/3、游戏和 UDP VPN。';

		o = s.taboption('protect', widgets.DeviceSelect, 'interfaces', '受控入口接口');
		o.multiple = true;
		o.noaliases = true;
		o.rmempty = false;
		o.description = '客户端进入路由器的 Linux 接口，一般为 br-lan；访客网桥需另加。不要填 UCI 的 lan。';
		o.validate = function(section, value) {
			if (!value || !value.length)
				return '至少选择一个受控入口接口';
			var values = Array.isArray(value) ? value : [value];
			if (values.length > 32 || values.some(function(device) {
				return !/^[a-zA-Z0-9_.:@-]{1,15}$/.test(device);
			})) return '接口名称无效，或数量超过 32 个';
			return true;
		};

		o = s.taboption('except', form.DynamicList, 'blocked_ports', '封禁的 TCP/UDP 目标端口');
		o.validate = validatePort;
		o.description = '默认 3478、5349。STUN 特征识别不看端口；此列表只做补充封禁。';

		o = s.taboption('except', form.Flag, 'allow_cloudflare_tunnel', '放行 Cloudflare Tunnel');
		o.rmempty = false;
		o.default = '1';
		o.description = '放行 UDP/TCP 7844。cloudflared 走 QUIC/HTTP2，不是 STUN。';

		o = s.taboption('except', form.Flag, 'allow_uu_remote', '放行网易 UU 远程');
		o.rmempty = false;
		o.default = '0';
		o.description = '放行 UU 的打洞和 UDP 中转。开启后，网页通话的同类打洞也会被放行。';

		o = s.taboption('except', form.DynamicList, 'stun_bypass_words', 'STUN 放行特征');
		o.validate = function(section, value) {
			if (!value)
				return true;
			var values = Array.isArray(value) ? value : [value];
			if (values.length > 16)
				return '放行特征词最多 16 个';
			if (values.some(function(word) {
				return !/^[A-Za-z0-9._-]{1,20}$/.test(word);
			})) return '仅允许字母、数字、点、下划线和连字符，最长 20 字节';
			return true;
		};
		o.description = '首个属性为 SOFTWARE 且值匹配时放行。Tailscale 填 tailnode。';

		o = s.taboption('except', form.DynamicList, 'udp_allow_ports', '严格模式 UDP 放行端口');
		o.depends('mode', 'strict');
		o.retain = true;
		o.validate = validatePort;
		o.description = '默认 DNS、DHCP、NTP、DHCPv6。STUN 拦截优先于这份名单。';

		o = s.taboption('update', form.DummyValue, '_update_status', '更新状态');
		o.rawhtml = true;
		o.renderWidget = function() {
			return updateEl;
		};

		o = s.taboption('update', form.Button, '_check_update', '手动检查');
		o.inputtitle = '检查更新';
		o.inputstyle = 'action';
		o.onclick = function() {
			return runLocked(function() {
				ui.addNotification(null, E('p', {}, '正在检查更新…'), 'info');
				return fs.exec(updater, ['check']).then(function(result) {
					if (result.code !== 0)
						ui.addNotification(null, E('p', {}, '暂时无法检查更新，请稍后重试'), 'error');
					else
						ui.addNotification(null, E('p', {}, result.stdout || '已是最新版本'), 'info');
				});
			});
		};

		o = s.taboption('update', form.Button, '_run_update', '立即更新');
		o.inputtitle = '立即更新';
		o.inputstyle = 'important';
		o.onclick = function() {
			return runLocked(function() {
				ui.addNotification(null, E('p', {}, '正在更新…'), 'info');
				return fs.exec(updater, ['run']).then(function(result) {
					if (result.code !== 0)
						ui.addNotification(null, E('p', {}, '暂时无法更新，请稍后重试'), 'error');
					else
						ui.addNotification(null, E('p', {}, result.stdout || '已是最新版本'), 'info');
				});
			});
		};

		o = s.taboption('update', form.Flag, 'auto_update', '每天自动更新');
		o.rmempty = false;
		o.default = '0';
		o.description = '开启后按设定时刻自动检查并安装。';

		o = s.taboption('update', form.Value, 'auto_update_hour', '检查时刻（小时）');
		o.datatype = 'range(0,23)';
		o.default = '3';
		o.rmempty = false;
		o.depends('auto_update', '1');
		o.description = '路由器本地时区的整点。保存并应用后写入 crontab。';

		return m.render().then(function(map) {
			var tab = map.querySelector('.cbi-tabmenu [data-tab="overview"]') ||
				map.querySelector('.cbi-tabmenu [data-tab-id="overview"]');
			if (tab)
				tab.click();
			poll.add(refresh, 5);
			refresh();
			return E('div', { 'class': 'webrtc-guard' }, [map]);
		});
	}
});
