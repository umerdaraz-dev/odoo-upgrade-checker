#!/bin/bash
v=$1
rm -rf $v
git clone -q --depth 1 --filter=blob:none --no-checkout --branch $v https://github.com/odoo/odoo $v || exit 1
cd $v
git sparse-checkout init --no-cone
cat > .git/info/sparse-checkout <<'P'
*.py
*.xml
*.js
!*/static/lib/*
!*/i18n/*
!*/tests/*
!*/static/tests/*
!*/demo/*
!*/l10n_*
!/addons/l10n_*/*
!/addons/test_*/*
!/odoo/addons/test_*/*
P
git checkout -q $v 2>&1 | tail -2
echo "$v done $(du -sh . | cut -f1) $(git ls-files | wc -l) files"
