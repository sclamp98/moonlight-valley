<template>
  <div id="app">
    <keep-alive>
      <router-view></router-view>
    </keep-alive>
  </div>
</template>

<script>

export default {
  name: 'App',
  data() {
    return {}
  },
  created() {},
  mounted() {},
  methods: {}
}
</script>

<style lang="less">
@import url('./assets/style/normalize.css');
@import url('./assets/style/icon.css');
@import url('./assets/style/variable.less');
@import url('./assets/style/responsive.less');
@import url('./assets/style/sugar.less');

::-webkit-scrollbar {
  width: 0px;
  height: 0px;
  background-color: #F5F5F5;
  display: none;
}

* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
  -webkit-touch-callout: none;  /* system default menu disabled */
  -webkit-user-select: none; /* webkit browsers */
  -khtml-user-select: none; /* early browsers */
  -moz-user-select: none;/* Firefox */
  -ms-user-select: none; /* IE10 */
  user-select: none;
  -webkit-tap-highlight-color: transparent;
  -webkit-overflow-scrolling: touch;
  /* hide the scrollbar */
  scrollbar-width: none;
}

html, body {
  background: #efe9dc;
  width: 100%;
  height: 100%;
  user-select: none;
  position: relative;
  overflow-x: scroll;
  overflow-y: hidden;
  color: @c-black;
}
#app {
  width: 100%;
  height: 100%;
}
a {
  text-decoration: none;
  color: @c-black;
}

</style>
