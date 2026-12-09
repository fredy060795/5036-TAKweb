#!/bin/bash
# takweb-ots – restarts ONLY the OpenTAKServer services, never the machine and never other web services.
# Installed as /usr/local/sbin/takweb-ots (root) by deploy/install-ots-watchdog.sh; TAKweb calls it through sudo
# (one sudoers line for exactly this file). Actions:
#   status   – state of the OTS services, nginx, PostgreSQL, RabbitMQ (one "name=state" per line)
#   restart  – start PostgreSQL/RabbitMQ only if they are stopped, then restart all OTS services
#   eud      – restart only the device connections (eud_handler, eud_handler_ssl)
#   nginx    – start nginx only if it is stopped (otherwise a graceful reload, websites stay online)
set -u
PATH=/usr/sbin:/usr/bin:/sbin:/bin

units() { # installed OTS services
  systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' \
    | grep -E '^(opentakserver[a-z_-]*|cot_parser|eud_handler|eud_handler_ssl)\.service$'
}
deps() { # what OTS needs: only started when stopped, never restarted
  systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' \
    | grep -E '^(postgresql|rabbitmq-server)\.service$'
}
startIfDown() { systemctl is-active --quiet "$1" || systemctl start "$1"; }

case "${1:-}" in
  status)
    for u in $(units) $(deps) nginx.service; do echo "${u%.service}=$(systemctl is-active "$u" 2>/dev/null)"; done
    # old blind restart crons still installed? (the admin warns; install-ots-watchdog.sh removes them)
    crontab -l 2>/dev/null | grep -qE "systemctl restart (eud_handler|postgresql)" && echo "restart-cron=present"
    true
    ;;
  restart)
    for u in $(deps); do startIfDown "$u"; done
    U=$(units)
    [ -n "$U" ] || { echo "no OpenTAKServer services found" >&2; exit 3; }
    systemctl restart $U
    startIfDown nginx.service
    ;;
  eud)
    U=$(units | grep -E '^eud_handler')
    [ -n "$U" ] || { echo "no eud_handler services found" >&2; exit 3; }
    systemctl restart $U
    ;;
  nginx)
    if systemctl is-active --quiet nginx; then nginx -t -q && systemctl reload nginx; else systemctl start nginx; fi
    ;;
  *) echo "usage: takweb-ots status|restart|eud|nginx" >&2; exit 2 ;;
esac
